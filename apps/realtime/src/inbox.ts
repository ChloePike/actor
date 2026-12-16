// The inbox a UserHub keeps (table `conversations`), one row per chat, written by each Conversation's fan-out. Kept
// apart from the Durable Object so it runs on any SQLite in tests.
import { PENDING_POSTS_SCHEMA } from "./pending-posts.ts";
import type { Sql } from "./reply-queue.ts";

/** What a Conversation tells each member's hub about a new message */
export interface ConversationUpdate {
  conversationId: string;
  lastSeq: number;
  preview: string;
  updatedAt: number;
  fromSelf: boolean;
  kind: "dm" | "group";
  peerId: string;
  peerKind: "human" | "character";
  title: string;
  avatar: string;
  lastSenderId: string;
  request: boolean;
}

export interface ConversationEntry {
  conversationId: string;
  kind: "dm" | "group";
  lastSeq: number;
  lastReadSeq: number;
  preview: string;
  peerId: string;
  title: string;
  avatar: string;
  lastSenderId: string;
  updatedAt: number;
  muted: boolean;
  pinned: boolean;
  request: boolean;
  /** DMs: how far the other member read, as far as it shares its reads (0 when the hub's account turned receipts off) */
  peerReadSeq: number;
}

export const INBOX_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS conversations (conversation_id TEXT PRIMARY KEY, last_seq INTEGER NOT NULL, last_read_seq INTEGER NOT NULL DEFAULT 0, preview TEXT NOT NULL DEFAULT '', peer_id TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS conversations_time ON conversations (updated_at DESC)",
];

/** Statements that bring the inbox from the version before to this one */
export const INBOX_MIGRATIONS: Record<number, string[]> = {
  2: [
    "ALTER TABLE conversations ADD COLUMN kind TEXT NOT NULL DEFAULT 'dm'",
    "ALTER TABLE conversations ADD COLUMN peer_kind TEXT NOT NULL DEFAULT 'human'",
    "ALTER TABLE conversations ADD COLUMN title TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE conversations ADD COLUMN avatar TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE conversations ADD COLUMN last_sender TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE conversations ADD COLUMN request INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE conversations ADD COLUMN muted INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE conversations ADD COLUMN pinned_at INTEGER",
    "CREATE INDEX IF NOT EXISTS conversations_pinned ON conversations (pinned_at DESC) WHERE pinned_at IS NOT NULL",
  ],
  3: [
    "ALTER TABLE conversations ADD COLUMN peer_read_seq INTEGER NOT NULL DEFAULT 0",
    // Rows a Conversation wrote before it knew its own id (its first `init` stored an empty one): nothing can open
    // them. The chat's real row is written by its next message.
    "DELETE FROM conversations WHERE conversation_id = ''",
  ],
  4: [],
  5: [PENDING_POSTS_SCHEMA],
};

/** Version 4 regroups the notifications table (`migrateNotificationGroups`, run by the hub); version 5 adds pending_posts */
export const INBOX_VERSION = 5;

/** Upserts the row for a new message; a row without a conversation id is refused, since nothing could open it. */
export function inboxUpdate(sql: Sql, e: ConversationUpdate): void {
  if (!e.conversationId) throw new Error("inbox update without a conversation id");
  sql.exec(
    `INSERT INTO conversations (conversation_id, last_seq, last_read_seq, preview, peer_id, updated_at, kind, peer_kind, title, avatar, last_sender, request)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq), preview = excluded.preview, updated_at = excluded.updated_at,
       title = excluded.title, avatar = excluded.avatar, last_sender = excluded.last_sender, request = excluded.request,
       last_read_seq = CASE WHEN ? THEN MAX(last_read_seq, excluded.last_seq) ELSE last_read_seq END`,
    e.conversationId,
    e.lastSeq,
    e.fromSelf ? e.lastSeq : 0,
    e.preview.slice(0, 120),
    e.peerId,
    e.updatedAt,
    e.kind,
    e.peerKind,
    e.title,
    e.avatar,
    e.lastSenderId,
    e.request ? 1 : 0,
    e.fromSelf ? 1 : 0,
  );
}

/** The other member of a DM read up to `seq` and shares its reads */
export function inboxPeerRead(sql: Sql, conversationId: string, seq: number): void {
  sql.exec("UPDATE conversations SET peer_read_seq = MAX(peer_read_seq, ?) WHERE conversation_id = ? AND kind = 'dm'", seq, conversationId);
}

/** `receipts` false: the hub's account turned read receipts off, so it sees no one else's either (reciprocal). */
export function inboxEntry(r: Record<string, unknown>, receipts: boolean): ConversationEntry {
  return {
    conversationId: r.conversation_id as string,
    kind: r.kind as "dm" | "group",
    lastSeq: r.last_seq as number,
    lastReadSeq: r.last_read_seq as number,
    preview: r.preview as string,
    peerId: r.peer_id as string,
    title: r.title as string,
    avatar: r.avatar as string,
    lastSenderId: r.last_sender as string,
    updatedAt: r.updated_at as number,
    muted: !!r.muted,
    pinned: r.pinned_at != null,
    request: !!r.request,
    peerReadSeq: receipts ? ((r.peer_read_seq as number | undefined) ?? 0) : 0,
  };
}
