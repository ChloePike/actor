/**
 * UserHub: one SQLite Durable Object per account.
 * Holds the hot state: live sockets, notifications, home timeline cache, conversation list, unread counts, and the
 * recommendation state (interest vector, author affinity, served items, cached "For you" lists).
 * Reading it is one call to an object near the user instead of D1 queries.
 *
 * Cost controls:
 * - WebSocket Hibernation: idle sockets use no memory and no duration
 * - text "ping"/"pong" heartbeats are auto-answered without waking the object
 * - no alarms (they would prevent hibernation)
 */
import type { RealtimeEnv } from "./env.ts";
import { own } from "./exports.ts";
import { DurableObject } from "cloudflare:workers";
import { REALTIME_SUBPROTOCOL, decodeClient, ErrorCode, NotificationKind } from "@app/contracts/realtime";
import { AppError, createLogger } from "@app/core";
import { RecommendState, type Feed, type ListItem, type ReadRequest, type ReadResult, type SignalInput } from "@app/domain/recommend/state";
import { MESSAGES_OFF_BIT, notificationAllowed } from "@app/domain/accounts";
import { assertCanChatAs } from "@app/domain/characters";
import { domainCtx } from "./ctx.ts";
import { frame } from "./frames.ts";

const TIMELINE_CAP = 1000;
const DAY_MS = 86_400_000;
const NOTIF_CAP = 500;
/** A takeover watch lapses this long after its last subscribe; the studio chat renews it well before */
const WATCH_MS = 5 * 60_000;
const log = createLogger({ do: "UserHub" });

interface Attachment {
  accountId: string;
  sessionId: string;
  /**
   * Characters this socket may read and type as (takeover), until when. Checked against D1 on subscribe only, so
   * typing frames cost no query; a removed manager keeps it for at most WATCH_MS.
   */
  actingAs?: Record<string, number>;
}

export interface TimelineItem {
  postId: string;
  authorId: string;
  createdAt: number;
}

export interface ConversationEntry {
  conversationId: string;
  lastSeq: number;
  lastReadSeq: number;
  preview: string;
  peerId: string;
  updatedAt: number;
}

const NOTIF_KIND: Record<string, NotificationKind> = {
  like: NotificationKind.LIKE,
  reply: NotificationKind.REPLY,
  repost: NotificationKind.REPOST,
  follow: NotificationKind.FOLLOW,
  mention: NotificationKind.MENTION,
  tip: NotificationKind.TIP,
  episode: NotificationKind.EPISODE,
  system: NotificationKind.SYSTEM,
};

export class UserHub extends DurableObject<RealtimeEnv> {
  private sql: SqlStorage;
  private rec!: RecommendState;
  /** Copy of accounts.notify_off, pushed by the API when the account changes it */
  private notifyOff = 0;

  constructor(ctx: DurableObjectState, env: RealtimeEnv) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS timeline (post_id TEXT PRIMARY KEY, author_id TEXT NOT NULL, created_at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS timeline_time ON timeline (created_at DESC, post_id DESC);
        CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, kind TEXT NOT NULL, actor_id TEXT NOT NULL, subject_id TEXT NOT NULL, created_at INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS conversations (conversation_id TEXT PRIMARY KEY, last_seq INTEGER NOT NULL, last_read_seq INTEGER NOT NULL DEFAULT 0, preview TEXT NOT NULL DEFAULT '', peer_id TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS conversations_time ON conversations (updated_at DESC);
        CREATE TABLE IF NOT EXISTS chat_sends (at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS chat_sends_at ON chat_sends (at);
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      `);
      this.rec = new RecommendState((q, ...p) => this.sql.exec(q, ...p).toArray());
      const off = this.sql.exec("SELECT value FROM settings WHERE key = 'notify_off'").toArray()[0];
      this.notifyOff = (off?.value as number | undefined) ?? 0;
    });
    // Auto-answer text heartbeats without waking the object
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  // ---------- WebSocket ----------

  override async fetch(request: Request): Promise<Response> {
    const accountId = request.headers.get("x-account-id");
    const sessionId = request.headers.get("x-session-id") ?? "";
    if (!accountId) return new Response("Bad request", { status: 400 });
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, [sessionId]);
    server.serializeAttachment({ accountId, sessionId } satisfies Attachment);
    server.send(
      frame({
        case: "hello",
        value: { accountId, serverTimeMs: BigInt(Date.now()), heartbeatSec: 30, unread: this.unreadSummary() },
      }),
    );
    return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": REALTIME_SUBPROTOCOL } });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === "string") return; // binary frames only; text is heartbeat, already auto-answered
    const att = ws.deserializeAttachment() as Attachment;
    let f;
    try {
      f = decodeClient(new Uint8Array(message));
    } catch {
      ws.send(frame({ case: "error", value: { code: 4, message: "bad frame" } }));
      return;
    }
    const ack = f.seq;
    try {
      switch (f.body.case) {
        case "ping":
          ws.send(frame({ case: "pong", value: { clientTimeMs: f.body.value.clientTimeMs, serverTimeMs: BigInt(Date.now()) } }, ack));
          return;
        case "sendMessage": {
          const m = f.body.value;
          const r = await own(this.ctx).Conversation.getByName(m.conversationId).send(att.accountId, {
            clientId: m.clientId,
            text: m.content?.text ?? "",
            media: (m.content?.media ?? []).map((x) => ({ key: x.key, kind: x.kind, width: x.width, height: x.height, durationMs: x.durationMs, nsfw: x.nsfw, placeholder: x.placeholder })),
            maxPricePoints: m.content?.maxPricePoints ?? 0,
            replyToId: m.content?.replyToId ?? "",
          });
          if ("error" in r) ws.send(frame({ case: "error", value: { code: r.error, message: r.message } }, ack));
          else ws.send(frame({ case: "messageAccepted", value: { conversationId: m.conversationId, clientId: m.clientId, messageId: r.messageId, seq: BigInt(r.seq), createdAtMs: BigInt(r.createdAt), chargedPoints: r.charged } }, ack));
          return;
        }
        case "markRead": {
          const as = this.actor(att, f.body.value.asAccountId);
          if (as) await own(this.ctx).Conversation.getByName(f.body.value.conversationId).markRead(as, Number(f.body.value.upToSeq));
          return;
        }
        case "typing": {
          const as = this.actor(att, f.body.value.asAccountId);
          if (as) await own(this.ctx).Conversation.getByName(f.body.value.conversationId).typing(as);
          return;
        }
        case "resume":
          for (const c of f.body.value.cursors.slice(0, 50)) {
            const msgs = await own(this.ctx).Conversation.getByName(c.conversationId).history(att.accountId, Number(c.lastSeq), 200);
            for (const bytes of msgs) ws.send(bytes);
          }
          return;
        case "subscribe": {
          const t = f.body.value.topic?.kind;
          if (t?.case === "conversationId" && f.body.value.asAccountId) {
            const asId = f.body.value.asAccountId;
            const ok = (await this.mayActAs(att.accountId, asId)) && (await own(this.ctx).Conversation.getByName(t.value).watch(att.accountId, asId, Date.now() + WATCH_MS));
            if (!ok) return ws.send(frame({ case: "error", value: { code: ErrorCode.FORBIDDEN, message: "forbidden" } }, ack));
            ws.serializeAttachment({ ...att, actingAs: { ...att.actingAs, [asId]: Date.now() + WATCH_MS } } satisfies Attachment);
          }
          if (t?.case === "postId") {
            const counts = await own(this.ctx).CounterShard.getByName(shardOf(t.value)).get(t.value);
            ws.send(frame({ case: "counter", value: { postId: t.value, likes: BigInt(counts.likes), replies: BigInt(counts.replies), reposts: BigInt(counts.reposts), views: BigInt(counts.views) } }, ack));
          }
          return;
        }
        case "unsubscribe": {
          const t = f.body.value.topic?.kind;
          if (t?.case === "conversationId" && f.body.value.asAccountId) await own(this.ctx).Conversation.getByName(t.value).unwatch(att.accountId, f.body.value.asAccountId);
          return;
        }
        default:
          return;
      }
    } catch (e) {
      log.error("ws.message", { err: String(e), case: f.body.case });
      ws.send(frame({ case: "error", value: { code: 7, message: "internal" } }, ack));
    }
  }

  /** Who a frame acts as: the account itself, or a Character this socket subscribed to as (takeover); null = refused */
  private actor(att: Attachment, asId: string): string | null {
    if (!asId) return att.accountId;
    return (att.actingAs?.[asId] ?? 0) > Date.now() ? asId : null;
  }

  private async mayActAs(accountId: string, characterId: string): Promise<boolean> {
    const ctx = domainCtx(this.env, { toAccount: async () => {}, bumpCounter: async () => {} }, { id: accountId, tier: 0 });
    try {
      await assertCanChatAs(ctx, accountId, characterId);
      return true;
    } catch (e) {
      if (e instanceof AppError) return false;
      throw e;
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    ws.close(code, reason);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    ws.close(1011, "error");
  }

  private broadcast(bytes: Uint8Array): void {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(bytes);
      } catch {
        /* socket already closed */
      }
    }
  }

  /** Close sockets of a revoked session */
  disconnectSession(sessionId: string): void {
    for (const ws of this.ctx.getWebSockets(sessionId)) ws.close(4001, "session revoked");
  }

  // ---------- RPC called by other Workers / Durable Objects ----------

  /** Forward a frame to every live socket (messages, receipts, typing) */
  deliver(bytes: Uint8Array): void {
    this.broadcast(bytes);
  }

  /** The notify job already filters by accounts.notify_off; this catches jobs queued before a change. */
  notify(n: { id: string; kind: string; actorId: string; subjectId: string; createdAt: number }): void {
    if (!notificationAllowed(this.notifyOff, n.kind)) return;
    this.sql.exec("INSERT OR IGNORE INTO notifications (id, kind, actor_id, subject_id, created_at) VALUES (?, ?, ?, ?, ?)", n.id, n.kind, n.actorId, n.subjectId, n.createdAt);
    this.sql.exec(`DELETE FROM notifications WHERE id IN (SELECT id FROM notifications ORDER BY id DESC LIMIT -1 OFFSET ${NOTIF_CAP})`);
    this.broadcast(
      frame({
        case: "notification",
        value: { id: n.id, kind: NOTIF_KIND[n.kind] ?? NotificationKind.SYSTEM, actorId: n.actorId, subjectId: n.subjectId, createdAtMs: BigInt(n.createdAt), count: 1 },
      }),
    );
    this.broadcast(frame({ case: "unread", value: this.unreadSummary() }));
  }

  notifications(before: string | null, limit: number) {
    const rows = before
      ? this.sql.exec("SELECT id, kind, actor_id, subject_id, created_at, read FROM notifications WHERE id < ? ORDER BY id DESC LIMIT ?", before, limit).toArray()
      : this.sql.exec("SELECT id, kind, actor_id, subject_id, created_at, read FROM notifications ORDER BY id DESC LIMIT ?", limit).toArray();
    return rows as Array<{ id: string; kind: string; actor_id: string; subject_id: string; created_at: number; read: number }>;
  }

  setNotificationPrefs(notifyOff: number): void {
    this.notifyOff = notifyOff;
    this.sql.exec("INSERT INTO settings (key, value) VALUES ('notify_off', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", notifyOff);
    this.broadcast(frame({ case: "unread", value: this.unreadSummary() }));
  }

  markNotificationsRead(): void {
    this.sql.exec("UPDATE notifications SET read = 1 WHERE read = 0");
    this.broadcast(frame({ case: "unread", value: this.unreadSummary() }));
  }

  /** Home timeline (fan-out on write). Stores IDs only; the API hydrates them from D1 replicas. */
  timelinePush(items: TimelineItem[]): void {
    for (const it of items) this.sql.exec("INSERT OR IGNORE INTO timeline (post_id, author_id, created_at) VALUES (?, ?, ?)", it.postId, it.authorId, it.createdAt);
    if (Math.random() < 0.05) this.sql.exec(`DELETE FROM timeline WHERE post_id IN (SELECT post_id FROM timeline ORDER BY created_at DESC LIMIT -1 OFFSET ${TIMELINE_CAP})`);
    if (items.length) this.broadcast(frame({ case: "feedHint", value: { newItems: items.length } }));
  }

  timelineRemoveAuthor(authorId: string): void {
    this.sql.exec("DELETE FROM timeline WHERE author_id = ?", authorId);
  }

  timeline(before: { createdAt: number; postId: string } | null, limit: number): TimelineItem[] {
    const rows = before
      ? this.sql.exec("SELECT post_id, author_id, created_at FROM timeline WHERE (created_at, post_id) < (?, ?) ORDER BY created_at DESC, post_id DESC LIMIT ?", before.createdAt, before.postId, limit).toArray()
      : this.sql.exec("SELECT post_id, author_id, created_at FROM timeline ORDER BY created_at DESC, post_id DESC LIMIT ?", limit).toArray();
    return rows.map((r) => ({ postId: r.post_id as string, authorId: r.author_id as string, createdAt: r.created_at as number }));
  }

  conversationUpdated(e: { conversationId: string; lastSeq: number; preview: string; peerId: string; updatedAt: number; fromSelf: boolean }): void {
    this.sql.exec(
      `INSERT INTO conversations (conversation_id, last_seq, last_read_seq, preview, peer_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq), preview = excluded.preview, updated_at = excluded.updated_at,
         last_read_seq = CASE WHEN ? THEN MAX(last_read_seq, excluded.last_seq) ELSE last_read_seq END`,
      e.conversationId,
      e.lastSeq,
      e.fromSelf ? e.lastSeq : 0,
      e.preview.slice(0, 120),
      e.peerId,
      e.updatedAt,
      e.fromSelf ? 1 : 0,
    );
    this.broadcast(frame({ case: "unread", value: this.unreadSummary() }));
  }

  conversationRead(conversationId: string, upToSeq: number): void {
    this.sql.exec("UPDATE conversations SET last_read_seq = MAX(last_read_seq, ?) WHERE conversation_id = ?", upToSeq, conversationId);
    this.broadcast(frame({ case: "unread", value: this.unreadSummary() }));
  }

  conversations(before: number | null, limit: number): ConversationEntry[] {
    const rows = before
      ? this.sql.exec("SELECT * FROM conversations WHERE updated_at < ? ORDER BY updated_at DESC LIMIT ?", before, limit).toArray()
      : this.sql.exec("SELECT * FROM conversations ORDER BY updated_at DESC LIMIT ?", limit).toArray();
    return rows.map((r) => ({
      conversationId: r.conversation_id as string,
      lastSeq: r.last_seq as number,
      lastReadSeq: r.last_read_seq as number,
      preview: r.preview as string,
      peerId: r.peer_id as string,
      updatedAt: r.updated_at as number,
    }));
  }

  /**
   * Daily cap on messages this account sends to Characters, over the last 24 hours (like the Story cap).
   * Counts and records in one call; the object is single-threaded, so concurrent sends cannot both take the last slot.
   */
  useChatQuota(limit: number, now: number): boolean {
    this.sql.exec("DELETE FROM chat_sends WHERE at <= ?", now - DAY_MS);
    const used = this.sql.exec("SELECT COUNT(*) AS n FROM chat_sends").one().n as number;
    if (used >= limit) return false;
    this.sql.exec("INSERT INTO chat_sends (at) VALUES (?)", now);
    return true;
  }

  /** A page of the cached "For you" list, or the profile to rank a new one (with the follow timeline for the home feed). */
  recommendRead(feed: Feed, req: ReadRequest): ReadResult {
    const r = this.rec.read(feed, req);
    if ("miss" in r && feed === "post") {
      const rows = this.sql.exec("SELECT post_id, author_id FROM timeline WHERE created_at >= ? ORDER BY created_at DESC LIMIT 200", req.since).toArray();
      r.miss.followed = rows.map((t) => ({ id: t.post_id as string, authorId: t.author_id as string }));
    }
    return r;
  }

  recommendWrite(feed: Feed, list: { listId: string; items: ListItem[]; served: number; now: number }): void {
    this.rec.write(feed, list);
  }

  recommendSignal(input: SignalInput): void {
    this.rec.signal(input);
  }

  configChanged(version: number): void {
    this.broadcast(frame({ case: "configChanged", value: { version: BigInt(version) } }));
  }

  /** With message notifications off the badge stays at 0; each conversation still shows its own unread state. */
  unreadSummary(): { messages: number; notifications: number } {
    const m = this.notifyOff & MESSAGES_OFF_BIT ? 0 : (this.sql.exec("SELECT COUNT(*) AS n FROM conversations WHERE last_seq > last_read_seq").one().n as number);
    const n = this.sql.exec("SELECT COUNT(*) AS n FROM notifications WHERE read = 0").one().n as number;
    return { messages: m, notifications: n };
  }

  /** Account deletion: wipe this object */
  async destroy(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) ws.close(4002, "account deleted");
    await this.ctx.storage.deleteAll();
  }
}

export const COUNTER_SHARDS = 64;
export function shardOf(postId: string): string {
  let h = 0;
  for (let i = 0; i < postId.length; i++) h = (h * 31 + postId.charCodeAt(i)) | 0;
  return `shard-${Math.abs(h) % COUNTER_SHARDS}`;
}
