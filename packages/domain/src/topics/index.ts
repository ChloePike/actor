/**
 * Topics (hashtags). Posts are indexed by the search.index job; trending scores are recomputed by the 10-minute cron,
 * so reads are single covering-index ranges.
 */
import type { Page, PostView, TopicView } from "@app/contracts";
import { decodeCursor, encodeCursor } from "@app/core";
import { batch, many, one, stmt } from "@app/db";
import type { Ctx } from "../context.ts";
import * as posts from "../posts/index.ts";

const HOUR = 3600_000;
const MAX_TAGS_PER_POST = 10;
// A tag starts after a non-word character and must contain a letter ("#1" is not a topic).
const TAG = /(?:^|[^\p{L}\p{N}_&])#([\p{L}\p{M}\p{N}_]{1,50})/gu;

/** Distinct hashtags of a post, first spelling wins (topics are case-insensitive) */
export function extractHashtags(text: string): string[] {
  const seen = new Map<string, string>();
  for (const m of text.normalize("NFKC").matchAll(TAG)) {
    const tag = m[1]!;
    if (!/\p{L}/u.test(tag) || seen.has(tag.toLowerCase())) continue;
    seen.set(tag.toLowerCase(), tag);
    if (seen.size === MAX_TAGS_PER_POST) break;
  }
  return [...seen.values()];
}

/**
 * Brings a published post's hashtags in line with its text: tags no longer in it are removed, new ones added
 * (edits re-run this). Each counter write only happens when the (tag, post) row was actually inserted or deleted,
 * so redelivered jobs do not double count. topic_hours is not decremented for removed tags: it only feeds the
 * 24-hour trending score, which the stale count leaves within a day.
 */
export async function indexPost(ctx: Ctx, postId: string, text: string): Promise<void> {
  const tags = extractHashtags(text);
  const db = ctx.db.get("content");
  const current = await many<{ tag: string }>(db, "SELECT tag FROM hashtags WHERE post_id = ?", postId);
  const wanted = new Set(tags.map((t) => t.toLowerCase()));
  const had = new Set(current.map((r) => r.tag.toLowerCase()));
  const removed = current.filter((r) => !wanted.has(r.tag.toLowerCase())).map((r) => r.tag);
  const added = tags.filter((t) => !had.has(t.toLowerCase()));
  if (!removed.length && !added.length) return;
  const hour = Math.floor(ctx.now / HOUR);
  await batch(db, [
    ...removed.flatMap((tag) => [
      stmt(db, "DELETE FROM hashtags WHERE tag = ? AND post_id = ?", tag, postId),
      stmt(db, "UPDATE topics SET posts = MAX(posts - 1, 0) WHERE tag = ? AND changes() = 1", tag),
    ]),
    ...added.flatMap((tag) => [
      stmt(db, "INSERT OR IGNORE INTO hashtags (tag, post_id) VALUES (?, ?)", tag, postId),
      stmt(
        db,
        "INSERT INTO topics (tag, posts, last_post_at) SELECT ?, 1, ? WHERE changes() = 1 ON CONFLICT(tag) DO UPDATE SET posts = posts + 1, last_post_at = excluded.last_post_at",
        tag,
        ctx.now,
      ),
      stmt(db, "INSERT INTO topic_hours (hour, tag, posts) SELECT ?, ?, 1 WHERE changes() = 1 ON CONFLICT(hour, tag) DO UPDATE SET posts = posts + 1", hour, tag),
    ]),
  ]);
}

/** Cron: score = posts in the last 24 hours, each hour weighted down linearly with age. Idle tags drop to 0. */
export async function refreshScores(ctx: Ctx): Promise<void> {
  const db = ctx.db.get("content");
  const hour = Math.floor(ctx.now / HOUR);
  await batch(db, [
    stmt(db, "DELETE FROM topic_hours WHERE hour <= ?", hour - 24),
    stmt(db, "UPDATE topics SET score = 0 WHERE score > 0"),
    stmt(
      db,
      `UPDATE topics SET score = t.s
         FROM (SELECT tag, SUM(posts * (24 - (?1 - hour)) / 24.0) AS s FROM topic_hours WHERE hour > ?2 GROUP BY tag) AS t
        WHERE topics.tag = t.tag`,
      hour,
      hour - 24,
    ),
  ]);
}

/** Trending topics. Cursor = (score, tag); the tag is URI-encoded because cursors are base64 of Latin-1 text. */
export async function trending(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<TopicView>> {
  const c = decodeCursor(cursor);
  const rows = await many<{ tag: string; posts: number; score: number }>(
    ctx.db.get("content"),
    `SELECT tag, posts, score FROM topics INDEXED BY topics_trending
      WHERE score > 0 ${c ? "AND (score, tag) < (?, ?)" : ""} ORDER BY score DESC, tag DESC LIMIT ?`,
    ...(c ? [Number(c[0]), decodeURIComponent(c[1] ?? ""), limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({ tag: r.tag, posts: r.posts })),
    next: rows.length > limit && last ? encodeCursor([last.score, encodeURIComponent(last.tag)]) : null,
  };
}

/** Topic header; an unknown tag is an empty topic, not an error (the page invites the first post) */
export async function topic(ctx: Ctx, tag: string): Promise<TopicView> {
  const r = await one<{ tag: string; posts: number }>(ctx.db.get("content"), "SELECT tag, posts FROM topics WHERE tag = ?", tag);
  return r ?? { tag, posts: 0 };
}

/** Latest posts of a topic. Cursor = post ID (time-ordered) */
export async function latestPosts(ctx: Ctx, tag: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const c = decodeCursor(cursor);
  const rows = await many<{ post_id: string }>(
    ctx.db.get("content"),
    `SELECT post_id FROM hashtags WHERE tag = ? ${c ? "AND post_id < ?" : ""} ORDER BY post_id DESC LIMIT ?`,
    ...(c ? [tag, c[0], limit + 1] : [tag, limit + 1]),
  );
  const ids = rows.slice(0, limit).map((r) => r.post_id);
  return { items: await posts.hydrate(ctx, ids), next: rows.length > limit ? encodeCursor([ids[ids.length - 1]!]) : null };
}
