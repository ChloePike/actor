/**
 * Topics (hashtags). Posts are indexed by the search.index job; trending scores are recomputed by the 10-minute cron,
 * so reads are single covering-index ranges. Staff can block a topic: it keeps indexing posts but gets no score
 * (so it leaves the trending index) and its page is not served.
 */
import type { AdminTopicFilter, AdminTopicView, Page, PostView, TopicView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import * as graph from "../graph/index.ts";
import * as posts from "../posts/index.ts";

const HOUR = 3600_000;
const RECOMMENDED_MAX = 10;
// Posts older than this keep their last score (see the posts score cron in apps/jobs)
const POST_SCORE_WINDOW = 48 * HOUR;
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

/**
 * Cron, after the posts' scores: topic score = posts in the last 24 hours, each hour weighted down linearly with age.
 * Idle and blocked tags drop to 0. Then the hashtag rows of posts whose score may have moved (the post score cron's
 * window: recent or boosted) take their post's score for the "Top" tab.
 */
export async function refreshScores(ctx: Ctx): Promise<void> {
  const db = ctx.db.get("content");
  const hour = Math.floor(ctx.now / HOUR);
  const since = ctx.now - POST_SCORE_WINDOW;
  // Only rows whose score changed are written.
  const postScore = "UPDATE hashtags SET score = p.score FROM posts p WHERE p.id = hashtags.post_id AND hashtags.score <> p.score";
  await batch(db, [
    stmt(db, "DELETE FROM topic_hours WHERE hour <= ?", hour - 24),
    stmt(db, "UPDATE topics SET score = 0 WHERE score > 0"),
    stmt(
      db,
      `UPDATE topics SET score = t.s
         FROM (SELECT tag, SUM(posts * (24 - (?1 - hour)) / 24.0) AS s FROM topic_hours WHERE hour > ?2 GROUP BY tag) AS t
        WHERE topics.tag = t.tag AND topics.blocked_at IS NULL`,
      hour,
      hour - 24,
    ),
    // The time prefix of an ID: every post created after `since` has an ID at or above it.
    stmt(db, `${postScore} AND hashtags.post_id >= ?`, newId(since).slice(0, 10)),
    stmt(db, `${postScore} AND hashtags.post_id IN (SELECT id FROM posts INDEXED BY posts_boosted WHERE boost_until > ?)`, since),
  ]);
}

/** Trending topics. Cursor = (score, tag); the tag is URI-encoded because cursors are base64 of Latin-1 text. */
export async function trending(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<TopicView>> {
  const c = decodeCursor(cursor);
  const db = ctx.db.get("content");
  // Staff-recommended topics lead the first page and stay out of the scored range, so no page repeats them
  const [pinned, rows] = await Promise.all([
    c ? [] : many<{ tag: string; posts: number }>(db, "SELECT tag, posts FROM topics INDEXED BY topics_recommended WHERE recommended_at IS NOT NULL AND blocked_at IS NULL ORDER BY recommended_at DESC, tag DESC LIMIT ?", RECOMMENDED_MAX),
    many<{ tag: string; posts: number; score: number }>(
      db,
      `SELECT tag, posts, score FROM topics INDEXED BY topics_trending
        WHERE score > 0 AND recommended_at IS NULL ${c ? "AND (score, tag) < (?, ?)" : ""} ORDER BY score DESC, tag DESC LIMIT ?`,
      ...(c ? [Number(c[0]), decodeURIComponent(c[1] ?? ""), limit + 1] : [limit + 1]),
    ),
  ]);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: [...pinned, ...page].map((r) => ({ tag: r.tag, posts: r.posts })),
    next: rows.length > limit && last ? encodeCursor([last.score, encodeURIComponent(last.tag)]) : null,
  };
}

/**
 * Topic header with its followers; an unknown tag is an empty topic, not an error (the page invites the first post).
 * Blocked = not_found.
 */
export async function topic(ctx: Ctx, tag: string): Promise<TopicView> {
  const [r, follow] = await Promise.all([
    one<{ tag: string; posts: number; blocked_at: number | null; official: number }>(ctx.db.get("content"), "SELECT tag, posts, blocked_at, official FROM topics WHERE tag = ?", tag),
    accounts.topicFollow(ctx, tag, ctx.viewer?.id ?? null),
  ]);
  if (r?.blocked_at) throw new AppError("not_found");
  return { tag: r?.tag ?? tag, posts: r?.posts ?? 0, ...follow, official: !!r?.official };
}

/** Follow a topic (its posts become For you candidates, see recommend) or stop; blocked topics cannot be followed. */
export async function follow(ctx: Ctx, accountId: string, tag: string, on: boolean): Promise<void> {
  if (on) await assertNotBlocked(ctx, tag);
  await accounts.followTopic(ctx, accountId, tag, on);
}

/** Topic search (search page, composer picker): tags starting with the query (primary key range, case-insensitive), most posts first; blocked tags left out */
export async function search(ctx: Ctx, q: string, limit: number): Promise<TopicView[]> {
  const prefix = q.trim().replace(/^#/, "").normalize("NFKC");
  if (!prefix) return [];
  // Read a bounded range in key order, then rank it: a short prefix can match many tags.
  const rows = await many<{ tag: string; posts: number }>(
    ctx.db.get("content"),
    "SELECT tag, posts FROM (SELECT tag, posts, blocked_at FROM topics WHERE tag >= ? AND tag < ? ORDER BY tag LIMIT 200) WHERE blocked_at IS NULL AND posts > 0 ORDER BY posts DESC, tag LIMIT ?",
    prefix,
    `${prefix}\u{10FFFF}`,
    limit,
  );
  return rows.map((r) => ({ tag: r.tag, posts: r.posts }));
}

/** Authors of the top posts in these topics (public posts only), for suggested follows; most frequent first */
export async function topAuthors(ctx: Ctx, tags: string[], limit: number): Promise<string[]> {
  if (!tags.length) return [];
  const db = ctx.db.get("content");
  const perTag = await Promise.all(
    tags.slice(0, 10).map((tag) =>
      many<{ author_id: string }>(
        db,
        `SELECT p.author_id FROM hashtags h INDEXED BY hashtags_top JOIN posts p ON p.id = h.post_id
          WHERE h.tag = ? AND p.status = 'published' AND p.author_private = 0 ORDER BY h.score DESC, h.post_id DESC LIMIT 30`,
        tag,
      ),
    ),
  );
  const count = new Map<string, number>();
  for (const rows of perTag) for (const r of rows) count.set(r.author_id, (count.get(r.author_id) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
}

async function assertNotBlocked(ctx: Ctx, tag: string): Promise<void> {
  if (await one(ctx.db.get("content"), "SELECT 1 FROM topics WHERE tag = ? AND blocked_at IS NOT NULL", tag)) throw new AppError("not_found");
}

/** Latest posts of a topic, a public list (see posts.PUBLIC_POSTS). Cursor = post ID (time-ordered) */
export async function latestPosts(ctx: Ctx, tag: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  await assertNotBlocked(ctx, tag);
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx);
  return posts.collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string }>(
          db,
          `SELECT h.post_id AS id FROM hashtags h JOIN posts p ON p.id = h.post_id
            WHERE h.tag = ? AND ${posts.PUBLIC_POSTS} ${c ? "AND h.post_id < ?" : ""} ORDER BY h.post_id DESC LIMIT ?`,
          ...(c ? [tag, ex, c[0], n] : [tag, ex, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.id] })),
    cursor,
    limit,
  );
}

/** "Top" tab: the topic's posts by trending score (synced by refreshScores). Cursor = (score, post ID) */
export async function topPosts(ctx: Ctx, tag: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  await assertNotBlocked(ctx, tag);
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx);
  return posts.collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string; score: number }>(
          db,
          `SELECT h.post_id AS id, h.score FROM hashtags h INDEXED BY hashtags_top JOIN posts p ON p.id = h.post_id
            WHERE h.tag = ? AND ${posts.PUBLIC_POSTS} ${c ? "AND (h.score, h.post_id) < (?, ?)" : ""} ORDER BY h.score DESC, h.post_id DESC LIMIT ?`,
          ...(c ? [tag, ex, Number(c[0]), c[1], n] : [tag, ex, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.score, r.id] })),
    cursor,
    limit,
  );
}

interface AdminTopicRow { tag: string; posts: number; score: number; blocked_at: number | null; recommended_at: number | null; official: number }
const ADMIN_COLS = "tag, posts, score, blocked_at, recommended_at, official";

/** Rows with their followers (core) and posts of the last 7 days (a hashtags range per tag: post ids are time-ordered) */
async function adminViews(ctx: Ctx, rows: AdminTopicRow[]): Promise<AdminTopicView[]> {
  if (!rows.length) return [];
  const tags = rows.map((r) => r.tag);
  const [followers, week] = await Promise.all([
    accounts.topicFollowerCounts(ctx, tags),
    many<{ tag: string; n: number }>(
      ctx.db.get("content"),
      "SELECT j.value AS tag, (SELECT COUNT(*) FROM hashtags h WHERE h.tag = j.value AND h.post_id >= ?2) AS n FROM json_each(?1) j",
      JSON.stringify(tags),
      newId(ctx.now - 7 * 24 * HOUR).slice(0, 10),
    ),
  ]);
  const weekOf = new Map(week.map((w) => [w.tag.toLowerCase(), w.n]));
  return rows.map((r) => ({
    tag: r.tag,
    posts: r.posts,
    score: r.score,
    blockedAt: r.blocked_at,
    recommendedAt: r.recommended_at,
    official: !!r.official,
    followers: followers.get(r.tag.toLowerCase()) ?? 0,
    week: weekOf.get(r.tag.toLowerCase()) ?? 0,
  }));
}

/**
 * Admin topic list. "trending" and "blocked" are ranges on their partial indexes; a query instead lists tags starting
 * with it (primary key range, case-insensitive). Cursors carry the URI-encoded tag like the public list.
 */
export async function adminList(ctx: Ctx, filter: AdminTopicFilter, q: string, cursor: string | undefined, limit: number): Promise<Page<AdminTopicView>> {
  const db = ctx.db.get("content");
  const c = decodeCursor(cursor);
  const cols = ADMIN_COLS;
  let rows: AdminTopicRow[];
  let next: (r: AdminTopicRow) => Array<string | number>;
  const prefix = q.replace(/^#/, "").normalize("NFKC");
  if (prefix) {
    const after = c ? decodeURIComponent(c[0] ?? "") : null;
    rows = await many<AdminTopicRow>(
      db,
      `SELECT ${cols} FROM topics WHERE tag >= ? AND tag < ? ${after !== null ? "AND tag > ?" : ""} ${PREFIX_FILTER[filter]} ORDER BY tag LIMIT ?`,
      prefix,
      `${prefix}\u{10FFFF}`,
      ...(after !== null ? [after] : []),
      limit + 1,
    );
    next = (r) => [encodeURIComponent(r.tag)];
  } else if (filter === "blocked") {
    rows = await many<AdminTopicRow>(
      db,
      `SELECT ${cols} FROM topics INDEXED BY topics_blocked WHERE blocked_at IS NOT NULL ${c ? "AND (blocked_at, tag) < (?, ?)" : ""} ORDER BY blocked_at DESC, tag DESC LIMIT ?`,
      ...(c ? [Number(c[0]), decodeURIComponent(c[1] ?? ""), limit + 1] : [limit + 1]),
    );
    next = (r) => [r.blocked_at ?? 0, encodeURIComponent(r.tag)];
  } else if (filter === "recommended") {
    rows = await many<AdminTopicRow>(
      db,
      `SELECT ${cols} FROM topics INDEXED BY topics_recommended WHERE recommended_at IS NOT NULL ${c ? "AND (recommended_at, tag) < (?, ?)" : ""} ORDER BY recommended_at DESC, tag DESC LIMIT ?`,
      ...(c ? [Number(c[0]), decodeURIComponent(c[1] ?? ""), limit + 1] : [limit + 1]),
    );
    next = (r) => [r.recommended_at ?? 0, encodeURIComponent(r.tag)];
  } else if (filter === "official") {
    const after = c ? decodeURIComponent(c[0] ?? "") : null;
    rows = await many<AdminTopicRow>(db, `SELECT ${cols} FROM topics INDEXED BY topics_official WHERE official = 1 ${after !== null ? "AND tag > ?" : ""} ORDER BY tag LIMIT ?`, ...(after !== null ? [after] : []), limit + 1);
    next = (r) => [encodeURIComponent(r.tag)];
  } else {
    rows = await many<AdminTopicRow>(
      db,
      `SELECT ${cols} FROM topics INDEXED BY topics_trending WHERE score > 0 ${c ? "AND (score, tag) < (?, ?)" : ""} ORDER BY score DESC, tag DESC LIMIT ?`,
      ...(c ? [Number(c[0]), decodeURIComponent(c[1] ?? ""), limit + 1] : [limit + 1]),
    );
    next = (r) => [r.score, encodeURIComponent(r.tag)];
  }
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await adminViews(ctx, page), next: rows.length > limit && last ? encodeCursor(next(last)) : null };
}

const PREFIX_FILTER: Record<AdminTopicFilter, string> = { trending: "", recommended: "AND recommended_at IS NOT NULL", official: "AND official = 1", blocked: "AND blocked_at IS NOT NULL" };

async function adminOne(ctx: Ctx, tag: string): Promise<AdminTopicView> {
  const r = await one<AdminTopicRow>(ctx.db.get("content"), `SELECT ${ADMIN_COLS} FROM topics WHERE tag = ?`, tag);
  return (await adminViews(ctx, [r ?? { tag, posts: 0, score: 0, blocked_at: null, recommended_at: null, official: 0 }]))[0]!;
}

/** Recommend a topic in the trending list and/or mark it official. Either creates the topic when nobody used it yet. */
export async function setCuration(ctx: Ctx, tag: string, input: { recommended?: boolean; official?: boolean }): Promise<AdminTopicView> {
  const db = ctx.db.get("content");
  const rec = input.recommended === undefined ? null : input.recommended ? ctx.now : 0;
  const official = input.official === undefined ? null : input.official ? 1 : 0;
  await run(
    db,
    `INSERT INTO topics (tag, posts, last_post_at, recommended_at, official) VALUES (?1, 0, ?2, NULLIF(?3, 0), COALESCE(?4, 0))
     ON CONFLICT(tag) DO UPDATE SET
       recommended_at = CASE WHEN ?3 IS NULL THEN recommended_at WHEN ?3 = 0 THEN NULL ELSE COALESCE(recommended_at, ?3) END,
       official = COALESCE(?4, official)`,
    tag,
    ctx.now,
    rec,
    official,
  );
  return adminOne(ctx, tag);
}

/**
 * Block or unblock a topic. A tag nobody used yet can be blocked ahead of time. Blocking zeroes the score so the
 * topic leaves the trending list at once; unblocking lets the next score refresh bring it back.
 */
export async function setBlocked(ctx: Ctx, tag: string, blocked: boolean): Promise<AdminTopicView> {
  const db = ctx.db.get("content");
  if (blocked) {
    await run(
      db,
      "INSERT INTO topics (tag, posts, last_post_at, blocked_at) VALUES (?, 0, ?, ?) ON CONFLICT(tag) DO UPDATE SET blocked_at = COALESCE(blocked_at, excluded.blocked_at), score = 0",
      tag,
      ctx.now,
      ctx.now,
    );
  } else {
    await run(db, "UPDATE topics SET blocked_at = NULL WHERE tag = ?", tag);
  }
  return adminOne(ctx, tag);
}
