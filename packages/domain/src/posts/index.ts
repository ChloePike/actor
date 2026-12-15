import type { MediaView, Page, PostView, QueueItem, QueueTab } from "@app/contracts";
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
  /** Keep it in the content queue's drafts; scheduledAt is then only the plan */
  draft?: boolean;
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
  const planned = input.scheduledAt && input.scheduledAt > ctx.now ? input.scheduledAt : null;
  const status = input.draft ? "draft" : planned ? "scheduled" : "published";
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
    status,
    planned,
    ctx.now,
    ctx.now,
  );
  if (status === "published") await afterPublish(ctx, id, input.authorId, input.replyTo ?? null);
  return id;
}

/**
 * A post a Character wrote by itself (no acting human, so posted_by stays empty). With review on it waits in the
 * content queue as a draft planned for now; otherwise it is published at once.
 */
export async function createGenerated(ctx: Ctx, authorId: string, input: { text: string; nsfw: boolean; review: boolean }): Promise<string> {
  const id = newId(ctx.now);
  await run(
    ctx.db.get("content"),
    "INSERT INTO posts (id, author_id, kind, text, nsfw, status, review, publish_at, created_at, updated_at) VALUES (?, ?, 'post', ?, ?, ?, ?, ?, ?, ?)",
    id,
    authorId,
    input.text,
    input.nsfw ? 1 : 0,
    input.review ? "draft" : "published",
    input.review ? 1 : 0,
    input.review ? ctx.now : null,
    ctx.now,
    ctx.now,
  );
  if (!input.review) await afterPublish(ctx, id, authorId, null);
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
    if (parent && parent.author_id !== authorId) {
      jobs.push({ type: "notify", accountId: parent.author_id, kind: "reply", actorId: authorId, subjectId: postId });
      jobs.push({ type: "recommend.signal", accountId: authorId, signal: "reply", subject: "post", id: replyTo });
    }
  } else {
    jobs.push({ type: "fanout.post", postId, authorId }, { type: "recommend.index", subject: "post", id: postId });
  }
  await ctx.jobs.dispatchMany(jobs);
}

export async function remove(ctx: Ctx, actorId: string, postId: string): Promise<void> {
  const db = ctx.db.get("content");
  const p = await one<{ author_id: string }>(db, "SELECT author_id FROM posts WHERE id = ?", postId);
  if (!p) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  await run(db, "UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ?", ctx.now, postId);
  await ctx.jobs.dispatch({ type: "recommend.index", subject: "post", id: postId });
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
      { type: "recommend.index", subject: "post", id: postId },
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
  if (post && post.author_id !== accountId) {
    await ctx.jobs.dispatchMany([
      { type: "notify", accountId: post.author_id, kind: "like", actorId: accountId, subjectId: postId },
      { type: "recommend.signal", accountId, signal: "like", subject: "post", id: postId },
    ]);
  }
}

export async function bookmark(ctx: Ctx, accountId: string, postId: string, on: boolean): Promise<void> {
  const db = ctx.db.get("content");
  if (on) {
    const post = await visiblePost(ctx, postId, accountId);
    const r = await run(db, "INSERT OR IGNORE INTO bookmarks (account_id, post_id, created_at) VALUES (?, ?, ?)", accountId, postId, ctx.now);
    if (r.meta.changes && post.author_id !== accountId) await ctx.jobs.dispatch({ type: "recommend.signal", accountId, signal: "bookmark", subject: "post", id: postId });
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
    out.push({
      id: r.id,
      author,
      text: r.text,
      media: mediaViews(ctx, r.media),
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

function mediaViews(ctx: Ctx, json: string): MediaView[] {
  return (JSON.parse(json) as StoredMedia[]).map((m) => ({
    url: ctx.media.publicUrl(m.key),
    kind: m.kind,
    width: m.width,
    height: m.height,
    hls: m.hls ? ctx.media.publicUrl(m.hls) : undefined,
    poster: m.poster ? ctx.media.publicUrl(m.poster) : undefined,
  }));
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

/**
 * Trending by score (recomputed by a cron job), for anonymous viewers and as the recommender's fallback. Boosted
 * posts are left out (bought reach is only shown in labeled promoted slots) and so is NSFW, since an anonymous viewer
 * has no verified age. Cursor = (score, id)
 */
export async function trending(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const c = decodeCursor(cursor);
  const rows = await many<{ id: string; score: number }>(
    ctx.db.get("content"),
    `SELECT id, score FROM posts INDEXED BY posts_trending WHERE status = 'published' AND kind IN ('post', 'quote')
      AND nsfw = 0 AND (boost_until IS NULL OR boost_until <= ?) ${c ? "AND (score, id) < (?, ?)" : ""} ORDER BY score DESC, id DESC LIMIT ?`,
    ctx.now,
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

// Content queue: scheduled posts, drafts and generated drafts waiting for review.

interface QueueRow {
  id: string;
  author_id: string;
  text: string;
  media: string;
  nsfw: number;
  status: "scheduled" | "draft" | "published";
  review: number;
  publish_at: number | null;
  reply_to: string | null;
  created_at: number;
}

const QUEUE_COLS = "id, author_id, text, media, nsfw, status, review, publish_at, reply_to, created_at";

/**
 * One queue tab for the given authors (the caller has checked the viewer manages them).
 * Pending review is first in, first out; scheduled is by planned time; drafts and published are newest first.
 */
export async function queue(ctx: Ctx, authorIds: string[], tab: QueueTab, cursor: string | undefined, limit: number): Promise<Page<QueueItem>> {
  if (!authorIds.length) return { items: [], next: null };
  const c = decodeCursor(cursor);
  const authors = `author_id IN (${placeholders(authorIds.length)})`;
  let sql: string;
  let args: unknown[];
  if (tab === "scheduled") {
    sql = `SELECT ${QUEUE_COLS} FROM posts WHERE ${authors} AND status = 'scheduled' ${c ? "AND (publish_at, id) > (?, ?)" : ""} ORDER BY publish_at, id LIMIT ?`;
    args = c ? [Number(c[0]), c[1]] : [];
  } else {
    const where = { pending: "status = 'draft' AND review = 1", drafts: "status = 'draft' AND review = 0", published: "status = 'published' AND kind <> 'reply'" }[tab];
    const asc = tab === "pending";
    sql = `SELECT ${QUEUE_COLS} FROM posts WHERE ${authors} AND ${where} ${c ? `AND id ${asc ? ">" : "<"} ?` : ""} ORDER BY id ${asc ? "ASC" : "DESC"} LIMIT ?`;
    args = c ? [c[0]] : [];
  }
  const rows = await many<QueueRow>(ctx.db.get("content"), sql, ...authorIds, ...args, limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const people = await accounts.summaries(ctx, page.map((r) => r.author_id));
  const items = page.flatMap((r): QueueItem[] => {
    const author = people.get(r.author_id);
    if (!author) return [];
    const at = r.status === "published" ? r.created_at : r.publish_at;
    return [{ id: r.id, author, text: r.text, media: mediaViews(ctx, r.media), nsfw: !!r.nsfw, status: r.status, review: !!r.review, publishAt: at === null ? null : new Date(at).toISOString() }];
  });
  const next = rows.length > limit && last ? encodeCursor(tab === "scheduled" ? [last.publish_at ?? 0, last.id] : [last.id]) : null;
  return { items, next };
}

/** Generated drafts waiting for review, per author */
export async function pendingCounts(ctx: Ctx, authorIds: string[]): Promise<Map<string, number>> {
  if (!authorIds.length) return new Map();
  const rows = await many<{ author_id: string; n: number }>(
    ctx.db.get("content"),
    `SELECT author_id, COUNT(*) AS n FROM posts WHERE author_id IN (${placeholders(authorIds.length)}) AND status = 'draft' AND review = 1 GROUP BY author_id`,
    ...authorIds,
  );
  return new Map(rows.map((r) => [r.author_id, r.n]));
}

async function queued(ctx: Ctx, actorId: string, postId: string): Promise<QueueRow> {
  // A stale replica read is harmless: every write below is conditional on the queued status.
  const p = await one<QueueRow>(ctx.db.get("content"), `SELECT ${QUEUE_COLS} FROM posts WHERE id = ? AND status IN ('scheduled', 'draft')`, postId);
  if (!p) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  return p;
}

export interface QueuePatch {
  text?: string;
  nsfw?: boolean;
  /** Planned time; null unschedules (a scheduled post goes back to drafts) */
  publishAt?: number | null;
}

export async function updateQueued(ctx: Ctx, actorId: string, postId: string, patch: QueuePatch): Promise<void> {
  const p = await queued(ctx, actorId, postId);
  if (patch.text !== undefined && !patch.text.trim() && p.media === "[]") throw new AppError("bad_request", "empty post");
  if (patch.publishAt != null && patch.publishAt <= ctx.now) throw new AppError("bad_request", "publish time is in the past");
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (patch.text !== undefined) sets.push("text = ?"), vals.push(patch.text);
  if (patch.nsfw !== undefined) sets.push("nsfw = ?"), vals.push(patch.nsfw ? 1 : 0);
  if (patch.publishAt !== undefined) {
    sets.push("publish_at = ?");
    vals.push(patch.publishAt);
    if (p.status === "scheduled" && patch.publishAt === null) sets.push("status = 'draft'");
  }
  if (!sets.length) return;
  const r = await run(ctx.db.get("content"), `UPDATE posts SET ${sets.join(", ")}, updated_at = ? WHERE id = ? AND status IN ('scheduled', 'draft')`, ...vals, ctx.now, postId);
  if (!r.meta.changes) throw new AppError("conflict", "already published");
}

/**
 * Approve a draft or publish a queued post. A future planned time schedules it (unless immediately is set);
 * otherwise it is published now. Conditional on the queued status, so a concurrent cron run or a second
 * operator cannot publish it twice.
 */
export async function release(ctx: Ctx, actorId: string, postId: string, immediately: boolean): Promise<"published" | "scheduled"> {
  return releaseRow(ctx, await queued(ctx, actorId, postId), immediately);
}

async function releaseRow(ctx: Ctx, p: Pick<QueueRow, "id" | "author_id" | "publish_at" | "reply_to">, immediately: boolean): Promise<"published" | "scheduled"> {
  const db = ctx.db.get("content");
  if (!immediately && p.publish_at !== null && p.publish_at > ctx.now) {
    const r = await run(db, "UPDATE posts SET status = 'scheduled', review = 0, updated_at = ? WHERE id = ? AND status IN ('scheduled', 'draft')", ctx.now, p.id);
    if (!r.meta.changes) throw new AppError("conflict", "already published");
    return "scheduled";
  }
  const r = await run(db, "UPDATE posts SET status = 'published', review = 0, created_at = ?, updated_at = ? WHERE id = ? AND status IN ('scheduled', 'draft')", ctx.now, ctx.now, p.id);
  if (!r.meta.changes) throw new AppError("conflict", "already published");
  await afterPublish(ctx, p.id, p.author_id, p.reply_to);
  return "published";
}

/** "Approve all" for the given authors (already checked by the caller); at most limit drafts per call */
export async function approveAll(ctx: Ctx, authorIds: string[], limit = 50): Promise<number> {
  if (!authorIds.length) return 0;
  const rows = await many<Pick<QueueRow, "id" | "author_id" | "publish_at" | "reply_to">>(
    ctx.db.get("content"),
    `SELECT id, author_id, publish_at, reply_to FROM posts WHERE author_id IN (${placeholders(authorIds.length)}) AND status = 'draft' AND review = 1 ORDER BY id LIMIT ?`,
    ...authorIds,
    limit,
  );
  let n = 0;
  for (const r of rows) {
    const done = await releaseRow(ctx, r, false).catch((e: unknown) => {
      if (e instanceof AppError && e.code === "conflict") return null;
      throw e;
    });
    if (done) n++;
  }
  return n;
}

/** Cron: publish scheduled posts that are due. Returns how many were published. */
export async function publishDue(ctx: Ctx, limit = 200): Promise<number> {
  const db = ctx.db.get("content");
  const due = await many<{ id: string; author_id: string; reply_to: string | null }>(
    db,
    "SELECT id, author_id, reply_to FROM posts WHERE status = 'scheduled' AND publish_at <= ? ORDER BY publish_at LIMIT ?",
    ctx.now,
    limit,
  );
  if (!due.length) return 0;
  // Conditional on status: a post unscheduled or deleted since the select stays as it is.
  const results = await batch(
    db,
    due.map((p) => stmt(db, "UPDATE posts SET status = 'published', created_at = ?, updated_at = ? WHERE id = ? AND status = 'scheduled'", ctx.now, ctx.now, p.id)),
  );
  let n = 0;
  for (const [i, p] of due.entries()) {
    if (!results[i]?.meta.changes) continue;
    await afterPublish(ctx, p.id, p.author_id, p.reply_to);
    n++;
  }
  return n;
}
