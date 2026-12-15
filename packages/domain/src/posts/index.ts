import type { MediaView, Page, PostView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, ftsQuery, many, one, placeholders, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import { entitlementsOf } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as graph from "../graph/index.ts";

export interface PostRow {
  id: string;
  author_id: string;
  kind: "post" | "reply" | "repost" | "quote";
  text: string;
  media: string;
  nsfw: number;
  reply_to: string | null;
  quote_of: string | null;
  repost_of: string | null;
  likes: number;
  replies: number;
  reposts: number;
  views: number;
  boost_until: number | null;
  created_at: number;
}

const COLS = "id, author_id, kind, text, media, nsfw, reply_to, quote_of, repost_of, likes, replies, reposts, views, boost_until, created_at";

interface StoredMedia {
  key: string;
  kind: "image" | "video";
  width: number;
  height: number;
  hls?: string;
  poster?: string;
}

export interface CreatePostInput {
  authorId: string;
  text: string;
  media: StoredMedia[];
  nsfw: boolean;
  replyTo?: string;
  quoteOf?: string;
  scheduledAt?: number;
}

export async function create(ctx: Ctx, actorId: string, input: CreatePostInput): Promise<string> {
  if (!input.text.trim() && !input.media.length) throw new AppError("bad_request", "empty post");
  if (!(await accounts.canManage(ctx, actorId, input.authorId))) throw new AppError("forbidden");
  const db = ctx.db.get("content");
  const id = newId(ctx.now);
  let rootId: string | null = null;
  if (input.replyTo) {
    const parent = await visiblePost(ctx, input.replyTo, input.authorId);
    rootId = parent.root_id ?? parent.id;
  }
  if (input.quoteOf) await visiblePost(ctx, input.quoteOf, input.authorId);
  const scheduled = input.scheduledAt && input.scheduledAt > ctx.now;
  await run(
    db,
    `INSERT INTO posts (id, author_id, posted_by, kind, text, media, nsfw, reply_to, root_id, quote_of, status, publish_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.authorId,
    actorId === input.authorId ? null : actorId,
    input.replyTo ? "reply" : input.quoteOf ? "quote" : "post",
    input.text,
    JSON.stringify(input.media),
    input.nsfw ? 1 : 0,
    input.replyTo ?? null,
    rootId,
    input.quoteOf ?? null,
    scheduled ? "scheduled" : "published",
    scheduled ? input.scheduledAt : null,
    ctx.now,
    ctx.now,
  );
  if (!scheduled) await afterPublish(ctx, id, input.authorId, input.replyTo ?? null);
  return id;
}

/** Post-publish side effects, all asynchronous: fan-out, search, moderation, notifications, counters */
export async function afterPublish(ctx: Ctx, postId: string, authorId: string, replyTo: string | null): Promise<void> {
  await run(ctx.db.get("core"), "UPDATE accounts SET posts = posts + 1 WHERE id = ?", authorId);
  const jobs: Parameters<Ctx["jobs"]["dispatchMany"]>[0] = [
    { type: "search.index", postId },
    { type: "moderation.scan", subject: "post", id: postId },
  ];
  if (replyTo) {
    await ctx.realtime.bumpCounter(replyTo, "replies", 1);
    const parent = await one<{ author_id: string }>(ctx.db.get("content"), "SELECT author_id FROM posts WHERE id = ?", replyTo);
    if (parent && parent.author_id !== authorId) jobs.push({ type: "notify", accountId: parent.author_id, kind: "reply", actorId: authorId, subjectId: postId });
  } else {
    jobs.push({ type: "fanout.post", postId, authorId });
  }
  await ctx.jobs.dispatchMany(jobs);
}

export async function remove(ctx: Ctx, actorId: string, postId: string): Promise<void> {
  const db = ctx.db.get("content");
  const p = await one<{ author_id: string }>(db, "SELECT author_id FROM posts WHERE id = ?", postId);
  if (!p) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  await run(db, "UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ?", ctx.now, postId);
}

/**
 * Text edit of a published or scheduled post, a membership entitlement (tiers[n].editContent) of the acting account.
 * Search and moderation run again on the new text.
 */
export async function edit(ctx: Ctx, actorId: string, postId: string, text: string): Promise<void> {
  const db = ctx.db.get("content");
  const p = await one<{ author_id: string; kind: PostRow["kind"]; media: string; status: string }>(db, "SELECT author_id, kind, media, status FROM posts WHERE id = ?", postId);
  if (!p || (p.status !== "published" && p.status !== "scheduled") || p.kind === "repost") throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  if (!(await entitlementsOf(ctx, actorId))?.editContent) throw new AppError("forbidden", "editing requires membership");
  if (!text.trim() && p.media === "[]") throw new AppError("bad_request", "empty post");
  await run(db, "UPDATE posts SET text = ?, updated_at = ? WHERE id = ?", text, ctx.now, postId);
  if (p.status === "published") {
    await ctx.jobs.dispatchMany([
      { type: "search.index", postId },
      { type: "moderation.scan", subject: "post", id: postId },
    ]);
  }
}

/** A published post the given account may see (private authors, blocks); not_found otherwise. */
async function visiblePost(ctx: Ctx, postId: string, viewerId: string | null): Promise<{ id: string; author_id: string; root_id: string | null }> {
  const p = await one<{ id: string; author_id: string; root_id: string | null }>(ctx.db.get("content"), "SELECT id, author_id, root_id FROM posts WHERE id = ? AND status = 'published'", postId);
  if (!p || (await graph.visibility(ctx, [p.author_id], viewerId)).hidden.has(p.author_id)) throw new AppError("not_found");
  return p;
}

export async function like(ctx: Ctx, accountId: string, postId: string, on: boolean): Promise<void> {
  const db = ctx.db.get("content");
  const post = on ? await visiblePost(ctx, postId, accountId) : null;
  const [r] = await batch(db, [
    on
      ? stmt(db, "INSERT OR IGNORE INTO likes (account_id, post_id, created_at) VALUES (?, ?, ?)", accountId, postId, ctx.now)
      : stmt(db, "DELETE FROM likes WHERE account_id = ? AND post_id = ?", accountId, postId),
  ]);
  if (!r?.meta.changes) return;
  // Counters are merged in CounterShard and flushed in batches, so a hot post cannot hammer D1
  await ctx.realtime.bumpCounter(postId, "likes", on ? 1 : -1);
  if (post && post.author_id !== accountId) await ctx.jobs.dispatch({ type: "notify", accountId: post.author_id, kind: "like", actorId: accountId, subjectId: postId });
}

export async function bookmark(ctx: Ctx, accountId: string, postId: string, on: boolean): Promise<void> {
  const db = ctx.db.get("content");
  if (on) {
    await visiblePost(ctx, postId, accountId);
    await run(db, "INSERT OR IGNORE INTO bookmarks (account_id, post_id, created_at) VALUES (?, ?, ?)", accountId, postId, ctx.now);
  } else await run(db, "DELETE FROM bookmarks WHERE account_id = ? AND post_id = ?", accountId, postId);
}

/**
 * Turn post IDs into views with at most 5 queries (posts, authors, visibility, my likes, my bookmarks), all replica-safe.
 * Input order is preserved; removed posts and posts the viewer may not see (graph.visibility) are skipped, so a page
 * can come back shorter than requested while its cursor still advances. Lists also drop authors the viewer blocked
 * or muted; `direct` (one post, or the author's own profile) keeps them.
 */
export async function hydrate(ctx: Ctx, ids: string[], opts: { direct?: boolean } = {}): Promise<PostView[]> {
  if (!ids.length) return [];
  const db = ctx.db.get("content");
  const rows = await many<PostRow>(db, `SELECT ${COLS} FROM posts WHERE id IN (${placeholders(ids.length)}) AND status = 'published'`, ...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const viewer = ctx.viewer?.id;
  const [authors, vis, liked, saved] = await Promise.all([
    accounts.summaries(ctx, rows.map((r) => r.author_id)),
    graph.visibility(ctx, rows.map((r) => r.author_id)),
    viewer ? many<{ post_id: string }>(db, `SELECT post_id FROM likes WHERE account_id = ? AND post_id IN (${placeholders(ids.length)})`, viewer, ...ids) : Promise.resolve([]),
    viewer ? many<{ post_id: string }>(db, `SELECT post_id FROM bookmarks WHERE account_id = ? AND post_id IN (${placeholders(ids.length)})`, viewer, ...ids) : Promise.resolve([]),
  ]);
  const likedSet = new Set(liked.map((r) => r.post_id));
  const savedSet = new Set(saved.map((r) => r.post_id));
  const out: PostView[] = [];
  for (const id of ids) {
    const r = byId.get(id);
    const author = r && authors.get(r.author_id);
    if (!r || !author || vis.hidden.has(r.author_id) || (!opts.direct && vis.filtered.has(r.author_id))) continue;
    const media = (JSON.parse(r.media) as StoredMedia[]).map(
      (m): MediaView => ({
        url: ctx.media.publicUrl(m.key),
        kind: m.kind,
        width: m.width,
        height: m.height,
        hls: m.hls ? ctx.media.publicUrl(m.hls) : undefined,
        poster: m.poster ? ctx.media.publicUrl(m.poster) : undefined,
      }),
    );
    out.push({
      id: r.id,
      author,
      text: r.text,
      media,
      nsfw: !!r.nsfw,
      createdAt: new Date(r.created_at).toISOString(),
      counts: { likes: r.likes, replies: r.replies, reposts: r.reposts, views: r.views },
      viewer: { liked: likedSet.has(r.id), reposted: false, bookmarked: savedSet.has(r.id) },
      replyTo: r.reply_to,
      boosted: !!r.boost_until && r.boost_until > ctx.now,
    });
  }
  return out;
}

async function pageOf(ctx: Ctx, sql: string, params: unknown[], limit: number, opts: { direct?: boolean } = {}): Promise<Page<PostView>> {
  const rows = await many<{ id: string }>(ctx.db.get("content"), sql, ...params, limit + 1);
  const more = rows.length > limit;
  const ids = rows.slice(0, limit).map((r) => r.id);
  return { items: await hydrate(ctx, ids, opts), next: more ? encodeCursor([ids[ids.length - 1]!]) : null };
}

/** Profile "Posts" tab; private_account / not_found when the viewer may not see the author */
export async function byAuthor(ctx: Ctx, authorId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  await graph.assertCanView(ctx, authorId);
  const c = decodeCursor(cursor);
  return pageOf(
    ctx,
    `SELECT id FROM posts WHERE author_id = ? AND status = 'published' AND kind <> 'reply' ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    c ? [authorId, c[0]] : [authorId],
    limit,
    { direct: true },
  );
}

/** Replies under a post the viewer may see; each reply is then filtered by its own author */
export async function replies(ctx: Ctx, postId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  await visiblePost(ctx, postId, ctx.viewer?.id ?? null);
  const c = decodeCursor(cursor);
  return pageOf(ctx, `SELECT id FROM posts WHERE reply_to = ? AND status = 'published' ${c ? "AND id > ?" : ""} ORDER BY id LIMIT ?`, c ? [postId, c[0]] : [postId], limit);
}

/** Profile "Likes" tab: gated by the liker's privacy, then each post by its author's */
export async function likedBy(ctx: Ctx, accountId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  await graph.assertCanView(ctx, accountId);
  const c = decodeCursor(cursor);
  return pageOf(
    ctx,
    `SELECT post_id AS id FROM likes WHERE account_id = ? ${c ? "AND post_id < ?" : ""} ORDER BY created_at DESC LIMIT ?`,
    c ? [accountId, c[0]] : [accountId],
    limit,
  );
}

/** For You: score including boosts (recomputed by a cron job). Cursor = (score, id) */
export async function trending(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const c = decodeCursor(cursor);
  const rows = await many<{ id: string; score: number }>(
    ctx.db.get("content"),
    `SELECT id, score FROM posts INDEXED BY posts_trending WHERE status = 'published' AND kind IN ('post', 'quote') ${c ? "AND (score, id) < (?, ?)" : ""} ORDER BY score DESC, id DESC LIMIT ?`,
    ...(c ? [Number(c[0]), c[1], limit + 1] : [limit + 1]),
  );
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await hydrate(ctx, page.map((r) => r.id)), next: more && last ? encodeCursor([last.score, last.id]) : null };
}

export async function search(ctx: Ctx, q: string, limit: number): Promise<PostView[]> {
  const match = ftsQuery(q);
  if (!match) return [];
  const rows = await many<{ rowid: number }>(ctx.db.get("content"), "SELECT rowid FROM posts_fts WHERE posts_fts MATCH ? ORDER BY rank LIMIT ?", match, limit);
  if (!rows.length) return [];
  const ids = await many<{ id: string }>(ctx.db.get("content"), `SELECT id FROM posts WHERE rowid IN (${placeholders(rows.length)})`, ...rows.map((r) => r.rowid));
  return hydrate(ctx, ids.map((r) => r.id));
}

export async function boost(ctx: Ctx, accountId: string, postId: string, hours: number): Promise<void> {
  const db = ctx.db.get("content");
  const p = await one<{ boost_until: number | null }>(db, "SELECT boost_until FROM posts WHERE id = ? AND status = 'published'", postId);
  if (!p) throw new AppError("not_found");
  const base = Math.max(p.boost_until ?? 0, ctx.now);
  await run(db, "UPDATE posts SET boost_until = ? WHERE id = ?", base + hours * 3600_000, postId);
  void accountId;
}
