/**
 * Conversation: one SQLite Durable Object per chat, a DM or a group.
 * Messages and membership are stored here and nowhere else (high volume, always read per chat).
 * Paid messages are charged here against the D1 commerce primary, transactionally.
 */
import type { RealtimeEnv } from "./env.ts";
import { own } from "./exports.ts";
import { DurableObject } from "cloudflare:workers";
import { CHAT_REACTIONS, type ChatMessageView, type ChatSearchMessage, type GroupRole, type MessageQuote } from "@app/contracts";
import { create, fromBinary, toBinary, type MessageInitShape } from "@bufbuild/protobuf";
import { MediaRefSchema, MessageContentSchema, ErrorCode, MediaKind } from "@app/contracts/realtime";
import { AppError, boostChatKey, counterShardOf, newId, statCounterKey, type ErrorCode as ApiErrorCode } from "@app/core";
import { one } from "@app/db";
import * as accounts from "@app/domain/accounts";
import { utcDay } from "@app/domain/analytics";
import * as commerce from "@app/domain/commerce";
import * as media from "@app/domain/media";
import { entitlementsOf } from "@app/domain/config";
import type { RealtimePort } from "@app/domain/context";
import { checkRate } from "@app/domain/moderation";
import { domainCtx, hubRateLimiter } from "./ctx.ts";
import { frame } from "./frames.ts";
import { groupResponders } from "./group-replies.ts";
import { messagePrice, type PriceLookup } from "./pricing.ts";
import { REPLY_QUEUE_SCHEMA, ReplyQueue, type ReplyStep } from "./reply-queue.ts";
import type { ConversationUpdate } from "./inbox.ts";

export interface OutgoingMessage {
  clientId: string;
  text: string;
  media: Array<{ key: string; kind: number; width: number; height: number; durationMs: number; nsfw: boolean; placeholder: string }>;
  maxPricePoints: number;
  replyToId: string;
  /** A post shared into the chat */
  postId?: string;
  /** Members @-mentioned (groups) */
  mentionIds?: string[];
  /** An account shared as a contact card */
  accountId?: string;
  place?: { label: string; placeId: string; lat: number; lng: number };
  /** A Story sound shared into the chat */
  soundId?: string;
  /** Only set by the API for Story replies; WebSocket frames never carry it through */
  story?: { storyId: string; authorId: string; previewUrl: string; nsfw: boolean };
}

type SendResult = { messageId: string; seq: number; createdAt: number; charged: number } | { error: ErrorCode; message: string };

/** A history entry as stored: media by key only, the API adds the URLs and the cards of a shared post, account or sound */
export type StoredMessage = Omit<ChatMessageView, "media" | "post" | "contact" | "sound"> & {
  media: Array<Omit<ChatMessageView["media"][number], "url" | "posterUrl">>;
  postId: string | null;
  contactId: string | null;
  soundId: string | null;
};

/** What a member (or the API, for staff and jobs) sees of the chat itself */
export interface ConversationState {
  kind: "dm" | "group";
  name: string;
  avatarKey: string | null;
  announcement: string;
  charactersSpeak: boolean;
  members: Array<{ accountId: string; kind: "human" | "character"; role: GroupRole }>;
  myRole: GroupRole;
  request: boolean;
  removed: boolean;
}

/** What a forward carries from the original message: its text, media and shared cards (a Story reply keeps its text) */
export interface ForwardContent {
  text: string;
  media: OutgoingMessage["media"];
  postId: string | null;
  accountId: string | null;
  place: OutgoingMessage["place"] | null;
  soundId: string | null;
}

type Content = MessageInitShape<typeof MessageContentSchema>;
type SystemKind = "created" | "added" | "removed" | "left" | "renamed" | "avatar" | "announcement" | "speak_on" | "speak_off" | "admin" | "member";

interface Member {
  account_id: string;
  kind: "human" | "character";
  last_read_seq: number;
  paid_start: number;
  role: GroupRole;
  /** 0 while the chat sits in this member's message requests */
  accepted: number;
  /** This member sees messages after this seq: the newest one when it joined, or when it deleted the chat */
  from_seq: number;
}

const MAX_TEXT = 4000;
/** How much of the answered message a reply keeps */
const REPLY_TEXT = 140;
const MAX_LABEL = 60;
const MAX_ID = 40;
const MAX_MEDIA = 10;
const SCHEMA_VERSION = 2;
const KIND_TOKEN: Record<number, string> = { [MediaKind.IMAGE]: "[image]", [MediaKind.VIDEO]: "[video]", [MediaKind.AUDIO]: "[voice]" };
const MEDIA_KIND_NAME: Record<number, "image" | "video" | "audio"> = { [MediaKind.IMAGE]: "image", [MediaKind.VIDEO]: "video", [MediaKind.AUDIO]: "audio" };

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
        -- One reaction per member and message
        CREATE TABLE IF NOT EXISTS reactions (message_id TEXT NOT NULL, account_id TEXT NOT NULL, emoji TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (message_id, account_id));
        -- Media an AI block took out of a message (MediaRef bytes and its place), put back if staff overturn the block
        CREATE TABLE IF NOT EXISTS held_media (message_id TEXT NOT NULL, key TEXT NOT NULL, item BLOB NOT NULL, pos INTEGER NOT NULL, PRIMARY KEY (message_id, key));
      `);
      this.migrate();
      // An object whose first `init` stored an empty id learns it here when the name is known (a stub of this Worker).
      if (!this.meta("id") && ctx.id.name) this.setMeta("id", ctx.id.name);
    });
  }

  /** Columns added after the first version; objects created before get them, and their search text, once. */
  private migrate(): void {
    const v = Number(this.meta("schema") ?? 1);
    if (v >= SCHEMA_VERSION) return;
    this.sql.exec(`
      ALTER TABLE members ADD COLUMN role TEXT NOT NULL DEFAULT 'member';
      ALTER TABLE members ADD COLUMN accepted INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE members ADD COLUMN from_seq INTEGER NOT NULL DEFAULT 0;
      -- Plain text of the message, for search
      ALTER TABLE messages ADD COLUMN body TEXT NOT NULL DEFAULT '';
      ALTER TABLE messages ADD COLUMN unsent INTEGER NOT NULL DEFAULT 0;
      -- Messages a member deleted for itself
      CREATE TABLE IF NOT EXISTS hidden (account_id TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (account_id, seq));
    `);
    for (const r of this.sql.exec("SELECT seq, content FROM messages").toArray()) {
      const text = fromBytes(r.content as ArrayBuffer).text;
      if (text) this.sql.exec("UPDATE messages SET body = ? WHERE seq = ?", text, r.seq);
    }
    this.setMeta("schema", String(SCHEMA_VERSION));
  }

  private meta(k: string): string | null {
    return (this.sql.exec("SELECT v FROM meta WHERE k = ?", k).toArray()[0]?.v as string | undefined) ?? null;
  }

  private setMeta(k: string, v: string): void {
    this.sql.exec("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v);
  }

  private isGroup(): boolean {
    return this.meta("kind") === "group";
  }

  /** Staff took the group down (a reported group): nothing can be read, sent or changed until restored */
  private isRemoved(): boolean {
    return this.meta("removed") === "1";
  }

  private realtimePort(): RealtimePort {
    return {
      toAccount: async () => {},
      bumpCounter: async (postId, field, delta) => own(this.ctx).CounterShard.getByName(counterShardOf(postId)).bump(postId, field, delta),
    };
  }

  /**
   * Called by the API when a DM is opened. `conversationId` is the name the object was reached by: a Durable Object
   * cannot rely on `ctx.id.name` (it is unset when the stub comes from another Worker), and every job and frame needs
   * the name to reach this object again. `request`: the chat lands in that member's message requests. Reopening
   * changes nothing for existing members.
   */
  init(conversationId: string, members: Array<{ accountId: string; kind: "human" | "character"; request?: boolean }>): void {
    for (const m of members) this.sql.exec("INSERT OR IGNORE INTO members (account_id, kind, accepted) VALUES (?, ?, ?)", m.accountId, m.kind, m.request ? 0 : 1);
    this.sql.exec("INSERT INTO meta (k, v) VALUES ('id', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE meta.v = ''", conversationId);
  }

  /** A new group: the creator owns it; the API already checked that each member may be added. */
  async createGroup(conversationId: string, ownerId: string, name: string, members: Array<{ id: string; kind: "human" | "character"; request: boolean }>): Promise<void> {
    if (this.meta("id")) return;
    this.setMeta("id", conversationId);
    this.setMeta("kind", "group");
    this.setMeta("name", name);
    this.setMeta("speak", "1");
    this.sql.exec("INSERT INTO members (account_id, kind, role) VALUES (?, 'human', 'owner')", ownerId);
    for (const m of members) this.sql.exec("INSERT OR IGNORE INTO members (account_id, kind, accepted) VALUES (?, ?, ?)", m.id, m.kind, m.request ? 0 : 1);
    await this.postSystem(ownerId, { kind: "created", targetIds: members.map((m) => m.id), text: name });
  }

  private members(): Member[] {
    return this.sql.exec("SELECT account_id, kind, last_read_seq, paid_start, role, accepted, from_seq FROM members ORDER BY rowid").toArray() as unknown as Member[];
  }

  private member(accountId: string): Member | null {
    return (this.sql.exec("SELECT account_id, kind, last_read_seq, paid_start, role, accepted, from_seq FROM members WHERE account_id = ?", accountId).toArray()[0] as unknown as Member | undefined) ?? null;
  }

  private conversationId(): string {
    return this.meta("id") || this.ctx.id.name || "";
  }

  private maxSeq(): number {
    return (this.sql.exec("SELECT COALESCE(MAX(seq), 0) AS s FROM messages").one().s as number) ?? 0;
  }

  /** The chat as `accountId` sees it; null for a non-member. With null (staff, jobs) the first member's view. */
  info(accountId: string | null): ConversationState | null {
    const members = this.members();
    const me = accountId ? members.find((m) => m.account_id === accountId) : members[0];
    if (!me) return null;
    return {
      kind: this.isGroup() ? "group" : "dm",
      name: this.meta("name") ?? "",
      avatarKey: this.meta("avatar") || null,
      announcement: this.meta("announcement") ?? "",
      charactersSpeak: this.meta("speak") !== "0",
      members: members.map((m) => ({ accountId: m.account_id, kind: m.kind, role: m.role })),
      myRole: me.role,
      request: !me.accepted,
      removed: this.isRemoved(),
    };
  }

  /**
   * A member's message. For a Character member this is its owner writing as it (the API checks who may): the message
   * carries no AI mark, which is what keeps the reply harness quiet (`takeoverQuietMinutes`), and the Character's
   * waiting reply is dropped. Model replies go through `postAsCharacter`.
   */
  async send(senderId: string, msg: OutgoingMessage): Promise<SendResult> {
    return this.post(senderId, msg, { ai: false });
  }

  /**
   * A member forwards a message (read with `forwardable` from its chat) into this one: a message of its own here, with
   * the forwarded mark, priced and capped like any other. The media objects are the original's, already claimed and
   * scanned (the API checked each), so they are not claimed again. Forwarding the same message here twice is one message.
   */
  async forward(senderId: string, sourceId: string, content: ForwardContent, maxPricePoints: number): Promise<SendResult> {
    return this.post(
      senderId,
      {
        clientId: `fwd:${sourceId}`,
        text: content.text,
        media: content.media,
        maxPricePoints,
        replyToId: "",
        postId: content.postId ?? undefined,
        accountId: content.accountId ?? undefined,
        place: content.place ?? undefined,
        soundId: content.soundId ?? undefined,
      },
      { ai: false, shared: true, forwarded: true },
    );
  }

  /**
   * What `accountId` may forward of a message it sees here. Group events, unsent messages and voice messages are not
   * forwardable; a Story reply goes without its Story card.
   */
  forwardable(accountId: string, messageId: string): ForwardContent | ApiErrorCode {
    const me = this.member(accountId);
    if (!me || this.isRemoved()) return "not_found";
    const r = this.sql.exec("SELECT seq, content, unsent FROM messages WHERE id = ? AND seq > ? AND seq NOT IN (SELECT seq FROM hidden WHERE account_id = ?)", messageId, me.from_seq, accountId).toArray()[0];
    if (!r) return "not_found";
    const c = fromBytes(r.content as ArrayBuffer);
    if (r.unsent || c.system || c.media.some((m) => m.kind === MediaKind.AUDIO)) return "not_forwardable";
    if (!hasContent(c)) return "not_forwardable";
    return {
      text: c.text,
      media: c.media.map((m) => ({ key: m.key, kind: m.kind, width: m.width, height: m.height, durationMs: m.durationMs, nsfw: m.nsfw, placeholder: m.placeholder })),
      postId: c.post?.postId || null,
      accountId: c.account?.accountId || null,
      place: c.place?.label ? { label: c.place.label, placeId: c.place.placeId, lat: c.place.lat, lng: c.place.lng } : null,
      soundId: c.sound?.soundId || null,
    };
  }

  /** `shared`: the media is not this message's own (a library asset or a forward), so it is not claimed for it */
  private async post(senderId: string, msg: OutgoingMessage, opts: { ai: boolean; shared?: boolean; forwarded?: boolean }): Promise<SendResult> {
    const members = this.members();
    const sender = members.find((m) => m.account_id === senderId);
    if (!sender) return { error: ErrorCode.FORBIDDEN, message: "not a member" };
    if (this.isRemoved()) return { error: ErrorCode.FORBIDDEN, message: "removed" };
    // Without its id the message could not be reached again: inbox rows, jobs and frames all need it.
    const conversationId = this.conversationId();
    if (!conversationId) return { error: ErrorCode.INTERNAL, message: "conversation id unknown" };
    if (!msg.text.trim() && !msg.media.length && !msg.postId && !msg.accountId && !msg.place?.label && !msg.soundId) return { error: ErrorCode.BAD_FRAME, message: "empty" };
    if ([msg.postId, msg.accountId, msg.soundId, msg.place?.placeId].some((x) => (x?.length ?? 0) > MAX_ID) || (msg.place?.label.length ?? 0) > MAX_LABEL) return { error: ErrorCode.BAD_FRAME, message: "too long" };
    if (msg.text.length > MAX_TEXT || msg.media.length > MAX_MEDIA) return { error: ErrorCode.BAD_FRAME, message: "too long" };
    const p = msg.place;
    if (p?.placeId && !(Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180)) return { error: ErrorCode.BAD_FRAME, message: "place" };
    if (msg.media.some((m) => !MEDIA_KIND_NAME[m.kind])) return { error: ErrorCode.BAD_FRAME, message: "media kind" };
    // A voice message is a message of its own.
    if (msg.media.some((m) => m.kind === MediaKind.AUDIO) && msg.media.length > 1) return { error: ErrorCode.BAD_FRAME, message: "voice alone" };

    // Idempotent: a resend with the same clientId returns the original result
    const dup = this.sql.exec("SELECT id, seq, created_at, charged FROM messages WHERE sender_id = ? AND client_id = ?", senderId, msg.clientId).toArray()[0];
    if (dup) return { messageId: dup.id as string, seq: dup.seq as number, createdAt: dup.created_at as number, charged: dup.charged as number };

    const ctx = domainCtx(this.env, this.realtimePort(), { id: senderId, tier: 0 }, hubRateLimiter(own(this.ctx).UserHub));
    const group = this.isGroup();
    // Anti-spam limit on what people send; a Character's generated replies are paced by the harness instead
    if (!opts.ai && sender.kind === "human") {
      try {
        await checkRate(ctx, senderId, "message");
      } catch (e) {
        if (e instanceof AppError && e.code === "rate_limited") return { error: ErrorCode.RATE_LIMITED, message: "rate" };
        throw e;
      }
    }
    const initiator = this.sql.exec("SELECT sender_id FROM messages ORDER BY seq LIMIT 1").toArray()[0];
    // features.paidMessages off: nothing is charged
    const pricedOn = (await ctx.config.get<{ paidMessages?: boolean }>("features", {})).paidMessages !== false;
    const priced = pricedOn
      ? await messagePrice(
          { group, memberIds: members.map((m) => m.account_id), initiatorId: (initiator?.sender_id as string | undefined) ?? null, senderStarted: sender.paid_start === 1 },
          senderId,
          this.priceLookup(),
        )
      : null;
    const memberIds = new Set(members.map((m) => m.account_id));
    const named = [...new Set(msg.mentionIds ?? [])].filter((id) => id !== senderId && memberIds.has(id));
    // Members who do not let the sender @mention them are not marked (who can @mention me); the text stays as written.
    const allowed = named.length ? await accounts.mentionable(ctx, senderId, named) : new Set<string>();
    const mentionIds = named.filter((id) => allowed.has(id));
    const characterIds = members.filter((m) => m.kind === "character" && m.account_id !== senderId).map((m) => m.account_id);

    // Who answers: only a person's message gets Character replies, so Characters never answer each other.
    let responders: string[] = [];
    if (sender.kind === "human" && characterIds.length) {
      if (group) {
        const recent = this.sql.exec("SELECT sender_id FROM messages ORDER BY seq DESC LIMIT 10").toArray().map((r) => r.sender_id as string).reverse();
        const replyTo = msg.replyToId ? (this.sql.exec("SELECT sender_id FROM messages WHERE id = ?", msg.replyToId).toArray()[0]?.sender_id as string | undefined) : undefined;
        responders = groupResponders({
          characterIds,
          mentionIds,
          speak: this.meta("speak") !== "0" && (await ctx.config.get<{ groupSpeak?: boolean }>("features", {})).groupSpeak !== false,
          replyToSenderId: replyTo ?? null,
          recentSenderIds: recent,
          maxMentioned: await ctx.config.get("chat.group_mention_replies", 3),
        });
      } else responders = characterIds;
    }

    // Daily cap on a human's messages that Characters answer, by the sender's tier. Paid messages count only with
    // chat.paid_counts_toward_cap (admin Rules). In a group the person can still talk to the others: only a message
    // that @-mentions a Character is refused, otherwise it goes without a Character reply.
    if (responders.length && (!priced || (await ctx.config.get<boolean>("chat.paid_counts_toward_cap", false)))) {
      const limit = (await entitlementsOf(ctx, senderId))?.chatPerDay ?? null;
      if (limit !== null && !(await own(this.ctx).UserHub.getByName(senderId).useChatQuota(limit, Date.now()))) {
        if (!group || mentionIds.some((id) => characterIds.includes(id))) return { error: ErrorCode.CHAT_LIMIT, message: `limit:${limit}` };
        responders = [];
      }
    }

    const now = Date.now();
    const id = newId(now);
    const ref = media.messageRef(this.conversationId(), id);
    const claims = opts.shared ? [] : msg.media.map((m) => ({ key: m.key, kind: MEDIA_KIND_NAME[m.kind]! }));
    if (claims.length) {
      try {
        await media.claimForMessage(ctx, senderId, ref, claims);
      } catch (e) {
        if (e instanceof AppError && e.code === "media_in_use") return { error: ErrorCode.FORBIDDEN, message: "media" };
        throw e;
      }
    }
    const refuse = async (error: ErrorCode, message: string): Promise<SendResult> => {
      if (claims.length) await media.releaseMessage(ctx, ref);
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
        if (claims.length) await media.releaseMessage(ctx, ref);
        throw e;
      }
      charged = price;
      this.sql.exec("UPDATE members SET paid_start = 1 WHERE account_id = ?", senderId);
    }

    const reply = msg.replyToId ? this.replySnapshot(sender, msg.replyToId) : undefined;
    const body: Content = {
      text: msg.text,
      media: msg.media,
      replyToId: reply ? msg.replyToId : "",
      reply,
      story: msg.story,
      post: msg.postId ? { postId: msg.postId } : undefined,
      account: msg.accountId ? { accountId: msg.accountId } : undefined,
      place: msg.place?.label ? msg.place : undefined,
      sound: msg.soundId ? { soundId: msg.soundId } : undefined,
      mentionIds,
      forwarded: opts.forwarded,
    };
    const preview = previewOf(create(MessageContentSchema, body));
    const seq = this.insert(id, senderId, msg.clientId, body, msg.text, charged, now);
    // Marked in the same step as the insert, so no reply check can see the text without its mark.
    if (opts.ai) this.sql.exec("INSERT INTO message_marks (id, ai) VALUES (?, 1) ON CONFLICT(id) DO UPDATE SET ai = 1", id);
    // Writing in a chat accepts it as a message request.
    this.sql.exec("UPDATE members SET last_read_seq = ?, accepted = 1 WHERE account_id = ?", seq, senderId);
    // A newer message from a person replaces any reply still waiting: its own reply job answers both.
    if (sender.kind === "human") this.replies.clear();
    else if (!opts.ai) this.replies.clear(senderId);

    // Daily message count for the admin dashboard, merged by CounterShard (spread over shards by conversation)
    const metric = sender.kind === "human" ? "messages_human" : "messages_character";
    this.ctx.waitUntil(own(this.ctx).CounterShard.getByName(counterShardOf(this.conversationId())).bump(statCounterKey(utcDay(now), metric), "views", 1).catch(() => {}));
    // A person starting a one-to-one chat: counted for the other side's running boost (its "chats" result)
    const peer = !group && !initiator && sender.kind === "human" ? members.find((m) => m.account_id !== senderId) : undefined;
    if (peer) this.ctx.waitUntil(own(this.ctx).CounterShard.getByName(counterShardOf(peer.account_id)).bump(boostChatKey(peer.account_id), "views", 1).catch(() => {}));
    this.fanOut({ id, seq, senderId, clientId: msg.clientId, body, now, preview });

    // Character recipients: queue a reply (model + memory run in the jobs Worker)
    const jobs = responders.map((characterId) => ({ type: "character.reply" as const, characterId, conversationId, messageId: id }));
    // Web Push to the people in the chat; the jobs Worker applies their message notification setting and quiet hours
    const pushes = members
      .filter((m) => m.kind === "human" && m.account_id !== senderId)
      .map((m) => ({ type: "push.send" as const, accountId: m.account_id, kind: "message", actorId: senderId, subjectId: conversationId }));
    if (jobs.length || pushes.length) await ctx.jobs.dispatchMany([...jobs, ...pushes]);

    return { messageId: id, seq, createdAt: now, charged };
  }

  /** What a reply keeps of the message it answers: one the sender sees, not a group event or an unsent one */
  private replySnapshot(sender: Member, messageId: string): Content["reply"] {
    const r = this.sql.exec("SELECT sender_id, content, unsent FROM messages WHERE id = ? AND seq > ? AND seq NOT IN (SELECT seq FROM hidden WHERE account_id = ?)", messageId, sender.from_seq, sender.account_id).toArray()[0];
    if (!r || r.unsent) return undefined;
    const c = fromBytes(r.content as ArrayBuffer);
    if (c.system) return undefined;
    return { messageId, senderId: r.sender_id as string, text: previewOf(c).slice(0, REPLY_TEXT) };
  }

  private insert(id: string, senderId: string, clientId: string, body: Content, text: string, charged: number, now: number): number {
    const content = toBinary(MessageContentSchema, create(MessageContentSchema, body));
    this.sql.exec("INSERT INTO messages (id, sender_id, client_id, content, charged, created_at, body) VALUES (?, ?, ?, ?, ?, ?, ?)", id, senderId, clientId, content, charged, now, text);
    return this.sql.exec("SELECT last_insert_rowid() AS s").one().s as number;
  }

  /** The update every member's UserHub keeps for its inbox row */
  private hubUpdate(m: Member, members: Member[], e: { seq: number; senderId: string; preview: string; updatedAt: number }): ConversationUpdate {
    const group = this.isGroup();
    const peer = group ? undefined : members.find((x) => x.account_id !== m.account_id);
    return {
      conversationId: this.conversationId(),
      lastSeq: e.seq,
      preview: e.preview,
      updatedAt: e.updatedAt,
      fromSelf: m.account_id === e.senderId,
      kind: group ? "group" : "dm",
      peerId: peer?.account_id ?? "",
      peerKind: peer?.kind ?? "human",
      title: group ? (this.meta("name") ?? "") : "",
      avatar: group ? (this.meta("avatar") ?? "") : "",
      lastSenderId: e.senderId,
      request: !m.accepted && m.account_id !== e.senderId,
    };
  }

  /** Deliver a stored message to every member's UserHub (all its devices, the sender's too) and to takeover watchers. */
  private fanOut(e: { id: string; seq: number; senderId: string; clientId: string; body: Content; now: number; preview: string }): void {
    const members = this.members();
    const bytes = frame({
      case: "chatMessage",
      value: { conversationId: this.conversationId(), messageId: e.id, seq: BigInt(e.seq), senderId: e.senderId, content: e.body, createdAtMs: BigInt(e.now), clientId: e.clientId },
    });
    const deliveries = members.map(async (m) => {
      const hub = own(this.ctx).UserHub.getByName(m.account_id);
      await hub.conversationUpdated(this.hubUpdate(m, members, { seq: e.seq, senderId: e.senderId, preview: e.preview, updatedAt: e.now }));
      await hub.deliver(bytes);
    });
    this.ctx.waitUntil(Promise.allSettled([...deliveries, ...this.toWatchers(bytes, null)]));
  }

  /** A group event, stored and delivered as a message of the member who caused it */
  private async postSystem(actorId: string, event: { kind: SystemKind; targetIds?: string[]; text?: string }): Promise<void> {
    const now = Date.now();
    const id = newId(now);
    const body: Content = { system: { kind: event.kind, actorId, targetIds: event.targetIds ?? [], text: event.text ?? "" } };
    const seq = this.insert(id, actorId, id, body, "", 0, now);
    this.sql.exec("UPDATE members SET last_read_seq = MAX(last_read_seq, ?) WHERE account_id = ?", seq, actorId);
    this.fanOut({ id, seq, senderId: actorId, clientId: id, body, now, preview: "[system]" });
  }

  /** Tells an account the chat changed for it (left, removed, deleted): its inbox row goes and open screens refetch. */
  private dropFor(accountId: string): void {
    const hub = own(this.ctx).UserHub.getByName(accountId);
    const conversationId = this.conversationId();
    this.ctx.waitUntil(Promise.allSettled([hub.conversationRemoved(conversationId), hub.deliver(frame({ case: "conversationChanged", value: { conversationId } }))]));
  }

  // ---------- Groups ----------

  /** Anyone in the group may add people; the API checked each may be added (privacy, blocks). Returns an error code. */
  async addMembers(actorId: string, add: Array<{ id: string; kind: "human" | "character"; request: boolean }>, limits: { maxMembers: number; maxCharacters: number }): Promise<ApiErrorCode | null> {
    if (!this.isGroup() || !this.member(actorId)) return "forbidden";
    if (this.isRemoved()) return "group_removed";
    const members = this.members();
    const fresh = add.filter((a) => !members.some((m) => m.account_id === a.id));
    if (!fresh.length) return null;
    const characters = members.filter((m) => m.kind === "character").length + fresh.filter((a) => a.kind === "character").length;
    if (members.length + fresh.length > limits.maxMembers || characters > limits.maxCharacters) return "group_full";
    const from = this.maxSeq();
    for (const a of fresh) this.sql.exec("INSERT INTO members (account_id, kind, accepted, from_seq, last_read_seq) VALUES (?, ?, ?, ?, ?)", a.id, a.kind, a.request ? 0 : 1, from, from);
    await this.postSystem(actorId, { kind: "added", targetIds: fresh.map((a) => a.id) });
    return null;
  }

  /** The owner removes anyone; admins remove members (not admins). */
  async removeMember(actorId: string, targetId: string): Promise<ApiErrorCode | null> {
    if (actorId === targetId) return this.leave(actorId);
    const actor = this.member(actorId);
    const target = this.member(targetId);
    if (!this.isGroup() || !actor || !target) return "not_found";
    if (!(actor.role === "owner" || (actor.role === "admin" && target.role === "member"))) return "forbidden";
    this.sql.exec("DELETE FROM members WHERE account_id = ?", targetId);
    this.sql.exec("DELETE FROM pending_replies WHERE character_id = ?", targetId);
    await this.postSystem(actorId, { kind: "removed", targetIds: [targetId] });
    this.dropFor(targetId);
    return null;
  }

  /** Leaving passes ownership to the first admin, else the longest-standing person. */
  async leave(accountId: string): Promise<ApiErrorCode | null> {
    const me = this.member(accountId);
    if (!this.isGroup() || !me) return "not_found";
    this.sql.exec("DELETE FROM members WHERE account_id = ?", accountId);
    if (me.role === "owner") {
      const next = this.members().filter((m) => m.kind === "human").sort((a, b) => (a.role === "admin" ? 0 : 1) - (b.role === "admin" ? 0 : 1))[0];
      if (next) this.sql.exec("UPDATE members SET role = 'owner' WHERE account_id = ?", next.account_id);
    }
    if (this.members().length) await this.postSystem(accountId, { kind: "left" });
    this.dropFor(accountId);
    return null;
  }

  /** Name, avatar, announcement and the speaking toggle: owner and admins. Each change leaves a line in the chat. */
  async updateGroup(actorId: string, patch: { name?: string; avatarKey?: string | null; announcement?: string; charactersSpeak?: boolean }): Promise<ApiErrorCode | null> {
    const actor = this.member(actorId);
    if (!this.isGroup() || !actor) return "not_found";
    if (this.isRemoved()) return "group_removed";
    if (actor.role === "member") return "forbidden";
    if (patch.name !== undefined && patch.name !== this.meta("name")) {
      this.setMeta("name", patch.name);
      await this.postSystem(actorId, { kind: "renamed", text: patch.name });
    }
    if (patch.avatarKey !== undefined && (patch.avatarKey ?? "") !== (this.meta("avatar") ?? "")) {
      this.setMeta("avatar", patch.avatarKey ?? "");
      await this.postSystem(actorId, { kind: "avatar" });
    }
    if (patch.announcement !== undefined && patch.announcement !== (this.meta("announcement") ?? "")) {
      this.setMeta("announcement", patch.announcement);
      await this.postSystem(actorId, { kind: "announcement", text: patch.announcement });
    }
    if (patch.charactersSpeak !== undefined && patch.charactersSpeak !== (this.meta("speak") !== "0")) {
      this.setMeta("speak", patch.charactersSpeak ? "1" : "0");
      await this.postSystem(actorId, { kind: patch.charactersSpeak ? "speak_on" : "speak_off" });
    }
    return null;
  }

  /** The owner makes people admins or members again. */
  async setRole(actorId: string, targetId: string, role: "admin" | "member"): Promise<ApiErrorCode | null> {
    const actor = this.member(actorId);
    const target = this.member(targetId);
    if (!this.isGroup() || !actor || !target) return "not_found";
    if (this.isRemoved()) return "group_removed";
    if (actor.role !== "owner" || target.role === "owner" || target.kind !== "human") return "forbidden";
    if (target.role === role) return null;
    this.sql.exec("UPDATE members SET role = ? WHERE account_id = ?", role, targetId);
    await this.postSystem(actorId, { kind: role, targetIds: [targetId] });
    return null;
  }

  // ---------- Per-member management ----------

  /** Accept a message request (writing in the chat accepts it too). */
  async accept(accountId: string): Promise<boolean> {
    if (!this.member(accountId)) return false;
    this.sql.exec("UPDATE members SET accepted = 1 WHERE account_id = ?", accountId);
    await own(this.ctx).UserHub.getByName(accountId).conversationAccepted(this.conversationId());
    return true;
  }

  /** Delete the chat for this member: its history so far is gone for it and the chat leaves its inbox until a new message. */
  clear(accountId: string): boolean {
    if (!this.member(accountId)) return false;
    const top = this.maxSeq();
    this.sql.exec("UPDATE members SET from_seq = ?, last_read_seq = MAX(last_read_seq, ?) WHERE account_id = ?", top, top, accountId);
    this.sql.exec("DELETE FROM hidden WHERE account_id = ?", accountId);
    this.dropFor(accountId);
    return true;
  }

  /** Delete one message for this member only. */
  hide(accountId: string, messageId: string): boolean {
    const me = this.member(accountId);
    const row = this.sql.exec("SELECT seq FROM messages WHERE id = ?", messageId).toArray()[0];
    if (!me || !row) return false;
    this.sql.exec("INSERT OR IGNORE INTO hidden (account_id, seq) VALUES (?, ?)", accountId, row.seq);
    return true;
  }

  /**
   * Unsend: the sender takes a message back from everyone within `windowMs`. Members see only the unsent mark (a paid
   * message stays paid) and its media objects are deleted; the stored text stays for a report filed on it.
   */
  async unsend(accountId: string, messageId: string, windowMs: number): Promise<ApiErrorCode | null> {
    const row = this.sql.exec("SELECT seq, sender_id, created_at, unsent FROM messages WHERE id = ?", messageId).toArray()[0];
    if (!row || row.sender_id !== accountId || !this.member(accountId)) return "not_found";
    if (row.unsent) return null;
    if ((row.created_at as number) < Date.now() - windowMs) return "unsend_expired";
    this.sql.exec("UPDATE messages SET body = '', unsent = 1 WHERE id = ?", messageId);
    this.sql.exec("DELETE FROM reactions WHERE message_id = ?", messageId);
    const conversationId = this.conversationId();
    await media.deleteForMessage(domainCtx(this.env, this.realtimePort(), { id: accountId, tier: 0 }), media.messageRef(conversationId, messageId));
    const members = this.members();
    const bytes = frame({ case: "messageUnsent", value: { conversationId, messageId } });
    const last = (row.seq as number) === this.maxSeq();
    this.ctx.waitUntil(
      Promise.allSettled([
        ...members.map(async (m) => {
          const hub = own(this.ctx).UserHub.getByName(m.account_id);
          // The inbox shows the unsent mark when it was the newest message; the chat keeps its place in the list.
          if (last) await hub.conversationPreview(conversationId, row.seq as number, "[unsent]");
          await hub.deliver(bytes);
        }),
        ...this.toWatchers(bytes, null),
      ]),
    );
    return null;
  }

  /** Messages of this chat whose text contains `q`, newest first. */
  search(accountId: string, q: string, limit: number): ChatSearchMessage[] {
    const me = this.member(accountId);
    const term = q.trim();
    if (!me || !term || this.isRemoved()) return [];
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = this.sql
      .exec(
        "SELECT seq, id, sender_id, body, created_at FROM messages WHERE seq > ? AND unsent = 0 AND body LIKE ? ESCAPE '\\' AND seq NOT IN (SELECT seq FROM hidden WHERE account_id = ?) ORDER BY seq DESC LIMIT ?",
        me.from_seq,
        like,
        accountId,
        Math.min(limit, 50),
      )
      .toArray();
    return rows.map((r) => ({ id: r.id as string, seq: r.seq as number, senderId: r.sender_id as string, text: r.body as string, createdAt: r.created_at as number }));
  }

  /** What the member's next message costs (paid messages); null when free. */
  async quote(accountId: string): Promise<MessageQuote | null> {
    const members = this.members();
    const me = members.find((m) => m.account_id === accountId);
    if (!me) return null;
    const initiator = this.sql.exec("SELECT sender_id FROM messages ORDER BY seq LIMIT 1").toArray()[0];
    const lookup = this.priceLookup();
    const priced = await messagePrice(
      { group: this.isGroup(), memberIds: members.map((m) => m.account_id), initiatorId: (initiator?.sender_id as string | undefined) ?? null, senderStarted: me.paid_start === 1 },
      accountId,
      lookup,
    );
    if (!priced) return null;
    const p = (await lookup.pricing(priced.payeeId))!;
    return { price: priced.price, startPrice: p.startPrice, perMessage: p.perMessage, started: me.paid_start === 1 };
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

  /** What a member sees: after its from_seq, without what it deleted for itself */
  private visible(accountId: string): { from: number } | null {
    const me = this.member(accountId);
    return me && !this.isRemoved() ? { from: me.from_seq } : null;
  }

  /** Catch-up after reconnect, returned as encoded frames */
  history(accountId: string, afterSeq: number, limit: number): Uint8Array[] {
    const v = this.visible(accountId);
    if (!v) return [];
    const conversationId = this.conversationId();
    const rows = this.sql
      .exec(
        "SELECT seq, id, sender_id, client_id, content, unsent, created_at FROM messages WHERE seq > ? AND seq NOT IN (SELECT seq FROM hidden WHERE account_id = ?) ORDER BY seq LIMIT ?",
        Math.max(afterSeq, v.from),
        accountId,
        Math.min(limit, 500),
      )
      .toArray();
    return rows.map((r) =>
      frame({
        case: "chatMessage",
        value: {
          conversationId,
          messageId: r.id as string,
          seq: BigInt(r.seq as number),
          senderId: r.sender_id as string,
          content: shown(r),
          createdAtMs: BigInt(r.created_at as number),
          clientId: r.client_id as string,
        },
      }),
    );
  }

  /** History page for scrolling up, newest first */
  page(accountId: string, beforeSeq: number | null, limit: number): { messages: StoredMessage[]; readUpTo: Record<string, number> } {
    const v = this.visible(accountId);
    if (!v) return { messages: [], readUpTo: {} };
    const rows = this.sql
      .exec(
        `SELECT seq, id, sender_id, content, unsent, charged, created_at FROM messages
          WHERE seq > ? ${beforeSeq ? "AND seq < ?" : ""} AND seq NOT IN (SELECT seq FROM hidden WHERE account_id = ?) ORDER BY seq DESC LIMIT ?`,
        ...(beforeSeq ? [v.from, beforeSeq, accountId, limit] : [v.from, accountId, limit]),
      )
      .toArray();
    const readUpTo: Record<string, number> = {};
    for (const m of this.members()) readUpTo[m.account_id] = m.last_read_seq;
    // A reply keeps its quote; once the answered message is unsent, only the unsent mark.
    const quoted = [...new Set(rows.map((r) => (r.unsent ? "" : fromBytes(r.content as ArrayBuffer).reply?.messageId)).filter((x): x is string => !!x))];
    const unsentQuoted = new Set(
      quoted.length ? this.sql.exec(`SELECT id FROM messages WHERE unsent = 1 AND id IN (${quoted.map(() => "?").join(",")})`, ...quoted).toArray().map((r) => r.id as string) : [],
    );
    const reactions = new Map<string, ChatMessageView["reactions"]>();
    if (rows.length) {
      const ids = rows.map((r) => r.id as string);
      for (const x of this.sql.exec(`SELECT message_id, account_id, emoji FROM reactions WHERE message_id IN (${ids.map(() => "?").join(",")}) ORDER BY created_at`, ...ids).toArray()) {
        const list = reactions.get(x.message_id as string) ?? [];
        list.push({ accountId: x.account_id as string, emoji: x.emoji as string });
        reactions.set(x.message_id as string, list);
      }
    }
    return {
      messages: rows.map((r) => {
        const c = shown(r);
        return {
          seq: r.seq as number,
          id: r.id as string,
          senderId: r.sender_id as string,
          text: c.text,
          media: c.media.map((m) => ({ key: m.key, kind: m.kind, width: m.width, height: m.height, durationMs: m.durationMs, nsfw: m.nsfw })),
          mediaRemoved: c.mediaRemoved,
          replyTo: c.reply?.messageId ? { id: c.reply.messageId, senderId: c.reply.senderId, text: unsentQuoted.has(c.reply.messageId) ? "[unsent]" : c.reply.text } : null,
          contactId: c.account?.accountId || null,
          place: c.place?.label ? { label: c.place.label, placeId: c.place.placeId || null, lat: c.place.placeId ? c.place.lat : null, lng: c.place.placeId ? c.place.lng : null } : null,
          soundId: c.sound?.soundId || null,
          story: c.story ? { storyId: c.story.storyId, authorId: c.story.authorId, previewUrl: c.story.previewUrl, nsfw: c.story.nsfw } : null,
          postId: c.post?.postId || null,
          mentionIds: c.mentionIds,
          system: c.system ? { kind: c.system.kind, actorId: c.system.actorId, targetIds: c.system.targetIds, text: c.system.text } : null,
          unsent: c.unsent,
          forwarded: c.forwarded,
          reactions: r.unsent ? [] : (reactions.get(r.id as string) ?? []),
          charged: r.charged as number,
          createdAt: r.created_at as number,
        };
      }),
      readUpTo,
    };
  }

  /**
   * `share` false: the reader turned read receipts off, so the others are not told. Each other member's hub drops the
   * receipt when that member turned them off (reciprocal).
   */
  async markRead(accountId: string, upToSeq: number, share = true): Promise<void> {
    const members = this.members();
    if (!members.some((m) => m.account_id === accountId)) return;
    this.sql.exec("UPDATE members SET last_read_seq = MAX(last_read_seq, ?) WHERE account_id = ?", upToSeq, accountId);
    const conversationId = this.conversationId();
    const receipt = frame({ case: "readReceipt", value: { conversationId, readerId: accountId, upToSeq: BigInt(upToSeq) } });
    const hubs = members.map((m) => ({ id: m.account_id, hub: own(this.ctx).UserHub.getByName(m.account_id) }));
    this.ctx.waitUntil(
      Promise.allSettled([
        ...hubs.map(({ id, hub }) =>
          id === accountId ? hub.conversationRead(conversationId, upToSeq) : share ? hub.receipt(receipt, this.isGroup() ? undefined : { conversationId, upToSeq }) : Promise.resolve(),
        ),
        ...(share ? this.toWatchers(receipt, accountId) : []),
      ]),
    );
  }

  /** A member's reaction (one per member and message; empty removes it), told to every member and watcher. */
  react(accountId: string, messageId: string, emoji: string): ApiErrorCode | null {
    const me = this.member(accountId);
    if (!me || this.isRemoved()) return "not_found";
    if (emoji && !(CHAT_REACTIONS as readonly string[]).includes(emoji)) return "bad_request";
    const r = this.sql.exec("SELECT content, unsent FROM messages WHERE id = ? AND seq > ?", messageId, me.from_seq).toArray()[0];
    if (!r || r.unsent || fromBytes(r.content as ArrayBuffer).system) return "not_found";
    if (emoji) {
      this.sql.exec(
        "INSERT INTO reactions (message_id, account_id, emoji, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(message_id, account_id) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at",
        messageId, accountId, emoji, Date.now(),
      );
    } else this.sql.exec("DELETE FROM reactions WHERE message_id = ? AND account_id = ?", messageId, accountId);
    const bytes = frame({ case: "reaction", value: { conversationId: this.conversationId(), messageId, accountId, emoji } });
    this.ctx.waitUntil(Promise.allSettled([...this.members().map((m) => own(this.ctx).UserHub.getByName(m.account_id).deliver(bytes)), ...this.toWatchers(bytes, null)]));
    return null;
  }

  /**
   * Moderation blocked an image of this message: it leaves the stored content and is kept aside until staff review
   * the block (the object itself is moved to quarantine by a job).
   */
  removeMedia(messageId: string, key: string): void {
    const row = this.sql.exec("SELECT content FROM messages WHERE id = ?", messageId).toArray()[0];
    if (!row) return;
    const c = fromBytes(row.content as ArrayBuffer);
    const pos = c.media.findIndex((m) => m.key === key);
    if (pos < 0) return;
    const next = toBinary(MessageContentSchema, create(MessageContentSchema, { ...c, media: c.media.filter((m) => m.key !== key), mediaRemoved: true }));
    this.sql.exec("INSERT OR REPLACE INTO held_media (message_id, key, item, pos) VALUES (?, ?, ?, ?)", messageId, key, toBinary(MediaRefSchema, c.media[pos]!), pos);
    this.sql.exec("UPDATE messages SET content = ? WHERE id = ?", next, messageId);
  }

  /** Staff overturned the block: the media goes back where it was; members see it when they next load the chat. */
  restoreMedia(messageId: string, key: string): void {
    const h = this.sql.exec("SELECT item, pos FROM held_media WHERE message_id = ? AND key = ?", messageId, key).toArray()[0];
    if (!h) return;
    this.sql.exec("DELETE FROM held_media WHERE message_id = ? AND key = ?", messageId, key);
    const row = this.sql.exec("SELECT content, unsent FROM messages WHERE id = ?", messageId).toArray()[0];
    if (!row || row.unsent) return;
    const c = fromBytes(row.content as ArrayBuffer);
    const media = [...c.media];
    media.splice(Math.min(Number(h.pos), media.length), 0, fromBinary(MediaRefSchema, new Uint8Array(h.item as ArrayBuffer)));
    const stillHeld = this.sql.exec("SELECT 1 FROM held_media WHERE message_id = ? LIMIT 1", messageId).toArray().length > 0;
    const next = toBinary(MessageContentSchema, create(MessageContentSchema, { ...c, media, mediaRemoved: stillHeld }));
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

  /**
   * Write back a Character reply generated by the jobs Worker. `asset`: media from the Character's library, already
   * scanned and shared by every message that sends it, so it is not claimed per message.
   */
  async postAsCharacter(characterId: string, text: string, mediaRefs: OutgoingMessage["media"] = [], opts: { asset?: boolean } = {}): Promise<SendResult> {
    return this.post(characterId, { clientId: newId(), text, media: mediaRefs, maxPricePoints: 0, replyToId: "" }, { ai: true, shared: opts.asset });
  }

  /** The newest messages, oldest first, with what the reply harness kept with each (message_marks). */
  chatLines(limit: number): Array<{ seq: number; id: string; senderId: string; text: string; createdAt: number; ai: boolean; heavy: boolean; asksLanguage: string | null }> {
    const rows = this.sql
      .exec(
        "SELECT m.seq, m.id, m.sender_id, m.content, m.created_at, k.ai, k.heavy, k.asks_language FROM messages m LEFT JOIN message_marks k ON k.id = m.id WHERE m.unsent = 0 ORDER BY m.seq DESC LIMIT ?",
        limit,
      )
      .toArray();
    return rows
      .reverse()
      .map((r) => ({ r, c: fromBytes(r.content as ArrayBuffer) }))
      .filter(({ c }) => !c.system)
      .map(({ r, c }) => ({
        seq: r.seq as number,
        id: r.id as string,
        senderId: r.sender_id as string,
        // The model reads what was sent, not only the words: a photo, a video, a voice message or a shared post.
        text: previewOf(c),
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
    if (!this.member(characterId)) return false;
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
  reportedMessage(
    messageId: string,
    reporterId: string | null,
  ): { id: string; senderId: string; text: string; media: Array<{ key: string; kind: number }>; held: Array<{ key: string; kind: number }>; createdAt: number } | null {
    if (reporterId !== null && !this.sql.exec("SELECT 1 FROM members WHERE account_id = ?", reporterId).toArray().length) return null;
    const r = this.sql.exec("SELECT id, sender_id, content, created_at FROM messages WHERE id = ?", messageId).toArray()[0];
    if (!r) return null;
    const c = fromBytes(r.content as ArrayBuffer);
    // Media an AI block took out of the message, still waiting for review
    const held = this.sql
      .exec("SELECT item FROM held_media WHERE message_id = ? ORDER BY pos", messageId)
      .toArray()
      .map((h) => fromBinary(MediaRefSchema, new Uint8Array(h.item as ArrayBuffer)));
    return {
      id: r.id as string,
      senderId: r.sender_id as string,
      text: c.text,
      media: c.media.map((m) => ({ key: m.key, kind: m.kind })),
      held: held.map((m) => ({ key: m.key, kind: m.kind })),
      createdAt: r.created_at as number,
    };
  }

  /**
   * A reported group for the moderation queue (staff only): its name, avatar, owner, size and newest texts. Like a
   * reported message, a user's report only opens a group the reporter is in.
   */
  reportedGroup(reporterId: string | null): { name: string; avatarKey: string | null; ownerId: string | null; members: number; removed: boolean; lines: Array<{ senderId: string; text: string }> } | null {
    if (!this.isGroup()) return null;
    const members = this.members();
    if (reporterId !== null && !members.some((m) => m.account_id === reporterId)) return null;
    const lines = this.sql
      .exec("SELECT sender_id, body FROM messages WHERE unsent = 0 AND body <> '' ORDER BY seq DESC LIMIT 8")
      .toArray()
      .reverse()
      .map((r) => ({ senderId: r.sender_id as string, text: r.body as string }));
    return {
      name: this.meta("name") ?? "",
      avatarKey: this.meta("avatar") || null,
      ownerId: members.find((m) => m.role === "owner")?.account_id ?? null,
      members: members.length,
      removed: this.isRemoved(),
      lines,
    };
  }

  /** Staff take a group down or restore it; members' open screens refetch. Returns the owner, null when not a group. */
  setRemoved(removed: boolean): { ownerId: string | null; changed: boolean } | null {
    if (!this.isGroup()) return null;
    const changed = this.isRemoved() !== removed;
    if (changed) {
      this.setMeta("removed", removed ? "1" : "0");
      if (removed) this.replies.clear();
      const conversationId = this.conversationId();
      const bytes = frame({ case: "conversationChanged", value: { conversationId } });
      this.ctx.waitUntil(Promise.allSettled(this.members().map((m) => own(this.ctx).UserHub.getByName(m.account_id).deliver(bytes))));
    }
    return { ownerId: this.members().find((m) => m.role === "owner")?.account_id ?? null, changed };
  }
}

/** The inbox preview of a message: its text, or a token for what it holds */
function previewOf(c: ReturnType<typeof fromBytes>): string {
  if (c.text) return c.text;
  if (c.media[0]) return KIND_TOKEN[c.media[0].kind]!;
  if (c.post?.postId) return "[post]";
  if (c.account?.accountId) return "[contact]";
  if (c.place?.label) return "[location]";
  if (c.sound?.soundId) return "[music]";
  return "";
}

function hasContent(c: ReturnType<typeof fromBytes>): boolean {
  return !!(c.text.trim() || c.media.length || c.post?.postId || c.account?.accountId || c.place?.label || c.sound?.soundId);
}

function fromBytes(buf: ArrayBuffer) {
  return fromBinary(MessageContentSchema, new Uint8Array(buf));
}

/** A message as members see it: an unsent one is only its mark */
function shown(r: Record<string, unknown>) {
  return r.unsent ? create(MessageContentSchema, { unsent: true }) : fromBytes(r.content as ArrayBuffer);
}
