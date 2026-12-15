/**
 * Conversation: one SQLite Durable Object per chat.
 * Messages are stored by seq here and nowhere else (high volume, always read per chat).
 * Paid messages are charged here against the D1 commerce primary, transactionally.
 */
import type { RealtimeEnv } from "./env.ts";
import { own } from "./exports.ts";
import { DurableObject } from "cloudflare:workers";
import type { ChatHistory, ChatMessageView } from "@app/contracts";
import { create, toBinary } from "@bufbuild/protobuf";
import { MessageContentSchema, ErrorCode, MediaKind } from "@app/contracts/realtime";
import { AppError, newId } from "@app/core";
import { one } from "@app/db";
import * as commerce from "@app/domain/commerce";
import * as media from "@app/domain/media";
import { entitlementsOf } from "@app/domain/config";
import type { RealtimePort } from "@app/domain/context";
import { domainCtx } from "./ctx.ts";
import { frame } from "./frames.ts";
import { messagePrice, type PriceLookup } from "./pricing.ts";
import { REPLY_QUEUE_SCHEMA, ReplyQueue, type ReplyStep } from "./reply-queue.ts";
import { shardOf } from "./user-hub.ts";

export interface OutgoingMessage {
  clientId: string;
  text: string;
  media: Array<{ key: string; kind: number; width: number; height: number; durationMs: number; nsfw: boolean; placeholder: string }>;
  maxPricePoints: number;
  replyToId: string;
  /** Only set by the API for Story replies; WebSocket frames never carry it through */
  story?: { storyId: string; authorId: string; previewUrl: string; nsfw: boolean };
}

type SendResult = { messageId: string; seq: number; createdAt: number; charged: number } | { error: ErrorCode; message: string };

/** A history entry as stored: media by key only, the API adds the public URLs */
type StoredMessage = Omit<ChatMessageView, "media"> & { media: Array<Omit<ChatMessageView["media"][number], "url">> };

interface Member {
  account_id: string;
  kind: "human" | "character";
  last_read_seq: number;
  paid_start: number;
}

export class Conversation extends DurableObject<RealtimeEnv> {
  private sql: SqlStorage;
  private readonly replies: ReplyQueue;

  constructor(ctx: DurableObjectState, env: RealtimeEnv) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.replies = new ReplyQueue(this.sql, (characterId, seq) => this.newerHumanThan(seq) || this.byHandAfter(characterId, seq));
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS members (account_id TEXT PRIMARY KEY, kind TEXT NOT NULL, last_read_seq INTEGER NOT NULL DEFAULT 0, paid_start INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS messages (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          sender_id TEXT NOT NULL,
          client_id TEXT NOT NULL,
          content BLOB NOT NULL,
          charged INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          UNIQUE (sender_id, client_id)
        );
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        -- Owners and managers watching the chat as a Character member (takeover): they get its frames until expires_at
        CREATE TABLE IF NOT EXISTS watchers (watcher_id TEXT NOT NULL, as_id TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (watcher_id, as_id));
        -- What the Character reply harness keeps with a message: written by a model (ai), read as heavy, a language asked for
        CREATE TABLE IF NOT EXISTS message_marks (id TEXT PRIMARY KEY, ai INTEGER NOT NULL DEFAULT 0, heavy INTEGER NOT NULL DEFAULT 0, asks_language TEXT);
        -- A Character reply waiting for its time (scheduleReply): typing shown, then each text, at human pace
        ${REPLY_QUEUE_SCHEMA}
      `);
    });
  }

  private realtimePort(): RealtimePort {
    return {
      toAccount: async () => {},
      bumpCounter: async (postId, field, delta) => own(this.ctx).CounterShard.getByName(shardOf(postId)).bump(postId, field, delta),
    };
  }

  /** Called once by the API when the chat is created */
  /**
   * `conversationId` is the name the object was reached by. A Durable Object cannot rely on `ctx.id.name` (it is unset
   * when the stub comes from another Worker), and every job and frame needs the name to reach this object again.
   */
  init(conversationId: string, members: Array<{ accountId: string; kind: "human" | "character" }>): void {
    for (const m of members) this.sql.exec("INSERT OR IGNORE INTO members (account_id, kind) VALUES (?, ?)", m.accountId, m.kind);
    this.sql.exec("INSERT INTO meta (k, v) VALUES ('id', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE meta.v = ''", conversationId);
  }

  private members(): Member[] {
    return this.sql.exec("SELECT account_id, kind, last_read_seq, paid_start FROM members").toArray() as unknown as Member[];
  }

  private conversationId(): string {
    return (this.sql.exec("SELECT v FROM meta WHERE k = 'id'").toArray()[0]?.v as string | undefined) || this.ctx.id.name || "";
  }

  /**
   * A member's message. For a Character member this is its owner writing as it (the API checks who may): the message
   * carries no AI mark, which is what keeps the reply harness quiet (`takeoverQuietMinutes`), and the Character's
   * waiting reply is dropped. Model replies go through `postAsCharacter`.
   */
  async send(senderId: string, msg: OutgoingMessage): Promise<SendResult> {
    return this.post(senderId, msg, false);
  }

  private async post(senderId: string, msg: OutgoingMessage, ai: boolean): Promise<SendResult> {
    const members = this.members();
    if (!members.some((m) => m.account_id === senderId)) return { error: ErrorCode.FORBIDDEN, message: "not a member" };
    if (!msg.text.trim() && !msg.media.length) return { error: ErrorCode.BAD_FRAME, message: "empty" };
    // Only images can be scanned without transcoding, so chat media is images only.
    if (msg.media.some((m) => m.kind !== MediaKind.IMAGE)) return { error: ErrorCode.BAD_FRAME, message: "images only" };

    // Idempotent: a resend with the same clientId returns the original result
    const dup = this.sql.exec("SELECT id, seq, created_at, charged FROM messages WHERE sender_id = ? AND client_id = ?", senderId, msg.clientId).toArray()[0];
    if (dup) return { messageId: dup.id as string, seq: dup.seq as number, createdAt: dup.created_at as number, charged: dup.charged as number };

    const ctx = domainCtx(this.env, this.realtimePort(), { id: senderId, tier: 0 });
    const sender = members.find((m) => m.account_id === senderId)!;
    const initiator = this.sql.exec("SELECT sender_id FROM messages ORDER BY seq LIMIT 1").toArray()[0];
    const priced = await messagePrice(
      { memberIds: members.map((m) => m.account_id), initiatorId: (initiator?.sender_id as string | undefined) ?? null, senderStarted: sender.paid_start === 1 },
      senderId,
      this.priceLookup(),
    );

    // Daily cap on a human's messages to Characters, by the sender's tier. Paid messages do not count
    // (the spec's suggestion while that rule is open).
    if (sender.kind === "human" && members.some((m) => m.kind === "character") && !priced) {
      const limit = (await entitlementsOf(ctx, senderId))?.chatPerDay ?? null;
      if (limit !== null && !(await own(this.ctx).UserHub.getByName(senderId).useChatQuota(limit, Date.now()))) {
        return { error: ErrorCode.CHAT_LIMIT, message: `limit:${limit}` };
      }
    }

    const now = Date.now();
    const id = newId(now);
    const ref = media.messageRef(this.conversationId(), id);
    if (msg.media.length) {
      try {
        await media.claimForMessage(ctx, senderId, ref, msg.media.map((m) => m.key));
      } catch (e) {
        if (e instanceof AppError && e.code === "media_in_use") return { error: ErrorCode.FORBIDDEN, message: "media" };
        throw e;
      }
    }
    const refuse = async (error: ErrorCode, message: string): Promise<SendResult> => {
      if (msg.media.length) await media.releaseMessage(ctx, ref);
      return { error, message };
    };

    let charged = 0;
    if (priced) {
      const { payeeId, price } = priced;
      if (price > msg.maxPricePoints) return refuse(ErrorCode.PAYMENT_REQUIRED, `price:${price}`);
      try {
        await commerce.transfer(ctx, {
          payerId: senderId,
          payeeId,
          points: price,
          paidReason: "message_sent",
          earnedReason: "message_received",
          ref: { type: "message", id: `${this.conversationId()}:${msg.clientId}` },
          idemKey: `msg:${this.conversationId()}:${senderId}:${msg.clientId}:${payeeId}`,
        });
      } catch (e) {
        if (e instanceof AppError && e.code === "payment_required") return refuse(ErrorCode.PAYMENT_REQUIRED, "insufficient points");
        if (msg.media.length) await media.releaseMessage(ctx, ref);
        throw e;
      }
      charged = price;
      this.sql.exec("UPDATE members SET paid_start = 1 WHERE account_id = ?", senderId);
    }

    const body = { text: msg.text, media: msg.media, replyToId: msg.replyToId, story: msg.story };
    const content = toBinary(MessageContentSchema, create(MessageContentSchema, body));
    this.sql.exec("INSERT INTO messages (id, sender_id, client_id, content, charged, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, senderId, msg.clientId, content, charged, now);
    const seq = this.sql.exec("SELECT last_insert_rowid() AS s").one().s as number;
    // Marked in the same step as the insert, so no reply check can see the text without its mark.
    if (ai) this.sql.exec("INSERT INTO message_marks (id, ai) VALUES (?, 1) ON CONFLICT(id) DO UPDATE SET ai = 1", id);
    this.sql.exec("UPDATE members SET last_read_seq = ? WHERE account_id = ?", seq, senderId);
    // A newer message from a person replaces any reply still waiting: its own reply job answers both.
    if (sender.kind === "human") this.replies.clear();
    else if (!ai) this.replies.clear(senderId);

    const conversationId = this.conversationId();
    const bytes = frame({
      case: "chatMessage",
      value: { conversationId, messageId: id, seq: BigInt(seq), senderId, content: body, createdAtMs: BigInt(now), clientId: msg.clientId },
    });
    const preview = msg.text || (msg.media.length ? "[media]" : "");
    // Deliver to every member's UserHub, including the sender's other devices, and to takeover watchers
    const deliveries = members.map(async (m) => {
      const hub = own(this.ctx).UserHub.getByName(m.account_id);
      const peer = members.find((x) => x.account_id !== m.account_id)?.account_id ?? "";
      await hub.conversationUpdated({ conversationId, lastSeq: seq, preview, peerId: peer, updatedAt: now, fromSelf: m.account_id === senderId });
      await hub.deliver(bytes);
    });
    this.ctx.waitUntil(Promise.allSettled([...deliveries, ...this.toWatchers(bytes, null)]));

    // Character recipients: queue a reply (model + memory run in the jobs Worker)
    const jobs = members
      .filter((m) => m.kind === "character" && m.account_id !== senderId)
      .map((m) => ({ type: "character.reply" as const, characterId: m.account_id, conversationId, messageId: id }));
    if (jobs.length) await ctx.jobs.dispatchMany(jobs);

    return { messageId: id, seq, createdAt: now, charged };
  }

  /** Prices are read from the D1 primary: a price just changed must not be undercut by a stale replica. */
  private priceLookup(): PriceLookup {
    const db = () => this.env.DB_CORE.withSession("first-unconstrained");
    return {
      pricing: async (accountId) => {
        const p = await one<{ start_price: number; per_message: number; exempt_followed: number }>(db(), "SELECT start_price, per_message, exempt_followed FROM message_pricing WHERE account_id = ?", accountId);
        return p ? { startPrice: p.start_price, perMessage: p.per_message, exemptFollowed: !!p.exempt_followed } : null;
      },
      follows: async (followerId, followeeId) => !!(await one(db(), "SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?", followerId, followeeId)),
    };
  }

  /**
   * Takeover: `watcherId` (already checked by its UserHub to be an owner or manager of `asId`) gets this chat's
   * messages, and the receipts and typing of the other members, until `expiresAt`. Its screen renews the watch.
   */
  watch(watcherId: string, asId: string, expiresAt: number): boolean {
    if (!this.members().some((m) => m.account_id === asId && m.kind === "character")) return false;
    this.sql.exec("DELETE FROM watchers WHERE expires_at <= ?", Date.now());
    this.sql.exec("INSERT INTO watchers (watcher_id, as_id, expires_at) VALUES (?, ?, ?) ON CONFLICT(watcher_id, as_id) DO UPDATE SET expires_at = excluded.expires_at", watcherId, asId, expiresAt);
    return true;
  }

  unwatch(watcherId: string, asId: string): void {
    this.sql.exec("DELETE FROM watchers WHERE watcher_id = ? AND as_id = ?", watcherId, asId);
  }

  /** Frames for the watchers; `fromId` set = a receipt or typing of that member, not sent to those watching as it */
  private toWatchers(bytes: Uint8Array, fromId: string | null): Promise<void>[] {
    const rows = this.sql.exec("SELECT DISTINCT watcher_id FROM watchers WHERE expires_at > ? AND as_id <> ?", Date.now(), fromId ?? "").toArray();
    return rows.map((r) => own(this.ctx).UserHub.getByName(r.watcher_id as string).deliver(bytes));
  }

  /** Catch-up after reconnect, returned as encoded frames */
  history(accountId: string, afterSeq: number, limit: number): Uint8Array[] {
    if (!this.members().some((m) => m.account_id === accountId)) return [];
    const conversationId = this.conversationId();
    const rows = this.sql.exec("SELECT seq, id, sender_id, client_id, content, created_at FROM messages WHERE seq > ? ORDER BY seq LIMIT ?", afterSeq, Math.min(limit, 500)).toArray();
    return rows.map((r) =>
      frame({
        case: "chatMessage",
        value: {
          conversationId,
          messageId: r.id as string,
          seq: BigInt(r.seq as number),
          senderId: r.sender_id as string,
          content: fromBytes(r.content as ArrayBuffer),
          createdAtMs: BigInt(r.created_at as number),
          clientId: r.client_id as string,
        },
      }),
    );
  }

  /** History page for scrolling up, newest first */
  page(accountId: string, beforeSeq: number | null, limit: number): Omit<ChatHistory, "peer" | "messages"> & { messages: StoredMessage[] } {
    if (!this.members().some((m) => m.account_id === accountId)) return { messages: [], readUpTo: {} as Record<string, number> };
    const rows = beforeSeq
      ? this.sql.exec("SELECT seq, id, sender_id, content, charged, created_at FROM messages WHERE seq < ? ORDER BY seq DESC LIMIT ?", beforeSeq, limit).toArray()
      : this.sql.exec("SELECT seq, id, sender_id, content, charged, created_at FROM messages ORDER BY seq DESC LIMIT ?", limit).toArray();
    const readUpTo: Record<string, number> = {};
    for (const m of this.members()) readUpTo[m.account_id] = m.last_read_seq;
    return {
      messages: rows.map((r) => {
        const c = fromBytes(r.content as ArrayBuffer);
        return {
          seq: r.seq as number,
          id: r.id as string,
          senderId: r.sender_id as string,
          text: c.text,
          media: c.media.map((m) => ({ key: m.key, kind: m.kind, width: m.width, height: m.height })),
          mediaRemoved: c.mediaRemoved,
          story: c.story ? { storyId: c.story.storyId, authorId: c.story.authorId, previewUrl: c.story.previewUrl, nsfw: c.story.nsfw } : null,
          charged: r.charged as number,
          createdAt: r.created_at as number,
        };
      }),
      readUpTo,
    };
  }

  async markRead(accountId: string, upToSeq: number): Promise<void> {
    const members = this.members();
    if (!members.some((m) => m.account_id === accountId)) return;
    this.sql.exec("UPDATE members SET last_read_seq = MAX(last_read_seq, ?) WHERE account_id = ?", upToSeq, accountId);
    const conversationId = this.conversationId();
    const receipt = frame({ case: "readReceipt", value: { conversationId, readerId: accountId, upToSeq: BigInt(upToSeq) } });
    this.ctx.waitUntil(
      Promise.allSettled(
        members.map((m) => {
          const hub = own(this.ctx).UserHub.getByName(m.account_id);
          return m.account_id === accountId ? hub.conversationRead(conversationId, upToSeq) : hub.deliver(receipt);
        }).concat(this.toWatchers(receipt, accountId)),
      ),
    );
  }

  /** Moderation blocked an image of this message: drop it from the stored content (the object itself is deleted by a job) */
  removeMedia(messageId: string, key: string): void {
    const row = this.sql.exec("SELECT content FROM messages WHERE id = ?", messageId).toArray()[0];
    if (!row) return;
    const c = fromBytes(row.content as ArrayBuffer);
    const kept = c.media.filter((m) => m.key !== key);
    if (kept.length === c.media.length) return;
    const next = toBinary(MessageContentSchema, create(MessageContentSchema, { ...c, media: kept, mediaRemoved: true }));
    this.sql.exec("UPDATE messages SET content = ? WHERE id = ?", next, messageId);
  }

  /** Typing indicator: forwarded, never stored */
  async typing(accountId: string): Promise<void> {
    const members = this.members();
    if (!members.some((m) => m.account_id === accountId)) return;
    const conversationId = this.conversationId();
    const bytes = frame({ case: "typing", value: { conversationId, accountId } });
    for (const m of members) {
      if (m.account_id !== accountId) this.ctx.waitUntil(own(this.ctx).UserHub.getByName(m.account_id).deliver(bytes));
    }
    for (const p of this.toWatchers(bytes, accountId)) this.ctx.waitUntil(p);
  }

  /** Write back a Character reply generated by the jobs Worker */
  async postAsCharacter(characterId: string, text: string, media: OutgoingMessage["media"] = []): Promise<SendResult> {
    return this.post(characterId, { clientId: newId(), text, media, maxPricePoints: 0, replyToId: "" }, true);
  }

  /** Recent context for generating a Character reply */
  recent(limit: number): Array<{ senderId: string; text: string }> {
    const rows = this.sql.exec("SELECT sender_id, content FROM messages ORDER BY seq DESC LIMIT ?", limit).toArray();
    return rows.reverse().map((r) => ({ senderId: r.sender_id as string, text: fromBytes(r.content as ArrayBuffer).text }));
  }

  /** The newest messages, oldest first, with what the reply harness kept with each (message_marks). */
  chatLines(limit: number): Array<{ seq: number; id: string; senderId: string; text: string; createdAt: number; ai: boolean; heavy: boolean; asksLanguage: string | null }> {
    const rows = this.sql
      .exec("SELECT m.seq, m.id, m.sender_id, m.content, m.created_at, k.ai, k.heavy, k.asks_language FROM messages m LEFT JOIN message_marks k ON k.id = m.id ORDER BY m.seq DESC LIMIT ?", limit)
      .toArray();
    return rows.reverse().map((r) => ({
      seq: r.seq as number,
      id: r.id as string,
      senderId: r.sender_id as string,
      text: fromBytes(r.content as ArrayBuffer).text,
      createdAt: r.created_at as number,
      ai: !!r.ai,
      heavy: !!r.heavy,
      asksLanguage: (r.asks_language as string | null) ?? null,
    }));
  }

  /** Keeps the classifier's read with a person's messages, for the turns after. */
  mark(ids: string[], marks: { heavy?: boolean; asksLanguage?: string | null }): void {
    for (const id of ids) {
      this.sql.exec(
        "INSERT INTO message_marks (id, heavy, asks_language) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET heavy = MAX(heavy, excluded.heavy), asks_language = COALESCE(excluded.asks_language, asks_language)",
        id,
        marks.heavy ? 1 : 0,
        marks.asksLanguage ?? null,
      );
    }
  }

  /**
   * Queues a Character reply to go out at human pace: typing at its time, then each text. A Durable Object alarm wakes
   * this object once per step, which is cheaper than a delayed queue message per text (each of those is a queue
   * operation, a Worker invocation and an RPC back here). Refused (false) when a person wrote after `answersSeq`: the
   * reply job of that newer message answers instead.
   */
  async scheduleReply(characterId: string, answersSeq: number, steps: ReplyStep[]): Promise<boolean> {
    if (!this.replies.schedule(characterId, answersSeq, steps)) return false;
    await this.armAlarm();
    return true;
  }

  override async alarm(): Promise<void> {
    await this.replies.runDue(Date.now(), (characterId, step) => (step.kind === "typing" ? this.typing(characterId) : this.postAsCharacter(characterId, step.text ?? "").then(() => {})));
    await this.armAlarm();
  }

  private newerHumanThan(seq: number): boolean {
    const humans = this.members().filter((m) => m.kind === "human").map((m) => m.account_id);
    if (!humans.length) return false;
    return this.sql.exec(`SELECT 1 FROM messages WHERE seq > ? AND sender_id IN (${humans.map(() => "?").join(",")}) LIMIT 1`, seq, ...humans).toArray().length > 0;
  }

  /** The Character's owner wrote as it after message `seq` (a Character message without the AI mark). */
  private byHandAfter(characterId: string, seq: number): boolean {
    return (
      this.sql.exec("SELECT 1 FROM messages m LEFT JOIN message_marks k ON k.id = m.id WHERE m.seq > ? AND m.sender_id = ? AND COALESCE(k.ai, 0) = 0 LIMIT 1", seq, characterId).toArray()
        .length > 0
    );
  }

  private async armAlarm(): Promise<void> {
    const next = this.replies.nextAt();
    if (next != null) await this.ctx.storage.setAlarm(Math.max(next, Date.now()));
  }

  /**
   * One message for the moderation queue; the API only calls it for staff. A user report only opens a message of a
   * conversation the reporter is in (reporterId null = filed by the system), so a forged report cannot expose
   * someone else's chat even to staff.
   */
  reportedMessage(messageId: string, reporterId: string | null): { id: string; senderId: string; text: string; media: Array<{ key: string; kind: number }>; createdAt: number } | null {
    if (reporterId !== null && !this.sql.exec("SELECT 1 FROM members WHERE account_id = ?", reporterId).toArray().length) return null;
    const r = this.sql.exec("SELECT id, sender_id, content, created_at FROM messages WHERE id = ?", messageId).toArray()[0];
    if (!r) return null;
    const c = fromBytes(r.content as ArrayBuffer);
    return { id: r.id as string, senderId: r.sender_id as string, text: c.text, media: c.media.map((m) => ({ key: m.key, kind: m.kind })), createdAt: r.created_at as number };
  }
}

import { fromBinary } from "@bufbuild/protobuf";
function fromBytes(buf: ArrayBuffer) {
  return fromBinary(MessageContentSchema, new Uint8Array(buf));
}
