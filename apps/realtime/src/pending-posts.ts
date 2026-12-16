// Posts the author published through the queue (posts.publishAsync) that D1 may not have yet, kept in the author's
// UserHub so the author sees them at once. Apart from the Durable Object so it runs on any SQLite in tests.
import type { PendingPostEntry } from "@app/contracts";
import type { Sql } from "./reply-queue.ts";

export const PENDING_POSTS_SCHEMA =
  "CREATE TABLE IF NOT EXISTS pending_posts (id TEXT PRIMARY KEY, author_id TEXT NOT NULL, reply_to TEXT, root_id TEXT, view TEXT NOT NULL, created_at INTEGER NOT NULL, done_at INTEGER, error TEXT)";

/** Unwritten posts one hub holds; beyond it `put` refuses */
export const PENDING_POSTS_MAX = 20;
/** A settled entry is kept this long so the D1 replicas catch up with the write (reads dedupe by id) */
export const SETTLED_KEEP_MS = 60_000;
/** A job that never settled (lost, or dead-lettered) stops showing after this */
export const PENDING_MAX_AGE_MS = 3_600_000;

/** False when the hub already holds PENDING_POSTS_MAX unwritten posts */
export function putPending(sql: Sql, e: Omit<PendingPostEntry, "doneAt" | "error">, now: number): boolean {
  pruneSettled(sql, now);
  const open = sql.exec("SELECT COUNT(*) AS n FROM pending_posts WHERE done_at IS NULL").toArray()[0]!.n as number;
  if (open >= PENDING_POSTS_MAX) return false;
  sql.exec("INSERT OR IGNORE INTO pending_posts (id, author_id, reply_to, root_id, view, created_at) VALUES (?, ?, ?, ?, ?, ?)", e.id, e.authorId, e.replyTo, e.rootId, JSON.stringify(e.view), e.createdAt);
  return true;
}

export function settlePending(sql: Sql, id: string, error: string | null, now: number): void {
  sql.exec("UPDATE pending_posts SET done_at = ?, error = ? WHERE id = ? AND done_at IS NULL", now, error, id);
}

export function listPending(sql: Sql, now: number): PendingPostEntry[] {
  pruneSettled(sql, now);
  return sql
    .exec("SELECT id, author_id, reply_to, root_id, view, created_at, done_at, error FROM pending_posts ORDER BY created_at DESC, id DESC LIMIT ?", PENDING_POSTS_MAX)
    .toArray()
    .map((r) => ({
      id: r.id as string,
      authorId: r.author_id as string,
      replyTo: (r.reply_to as string | null) ?? null,
      rootId: (r.root_id as string | null) ?? null,
      view: JSON.parse(r.view as string),
      createdAt: r.created_at as number,
      doneAt: (r.done_at as number | null) ?? null,
      error: (r.error as string | null) ?? null,
    }));
}

function pruneSettled(sql: Sql, now: number): void {
  sql.exec("DELETE FROM pending_posts WHERE (done_at IS NOT NULL AND done_at < ?) OR created_at < ?", now - SETTLED_KEEP_MS, now - PENDING_MAX_AGE_MS);
}
