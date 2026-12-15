import type { MediaView, Page, PostView, QueueItem, QueueTab } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, ftsQuery, many, one, placeholders, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import { entitlementsOf } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as graph from "../graph/index.ts";
import * as moderation from "../moderation/index.ts";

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
  edited_at: number | null;
}

const COLS = "id, author_id, kind, text, media, nsfw, reply_to, quote_of, repost_of, likes, replies, reposts, views, boost_until, created_at, edited_at";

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
    `INSERT INTO posts (id, author_id, posted_by, kind, text, media, nsfw, reply_to, root_id, quote_of, status, publish_at, author_private, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    await authorPrivate(ctx, input.authorId),
    ctx.now,
    ctx.now,
  );
  if (status === "published") await afterPublish(ctx, id, input.authorId, input.replyTo ?? null);
  return id;
}

/**
 * The author's privacy, copied onto the post. A replica may be a moment stale; the posts.privacy job rewrites the
 * column on every toggle and hydrate still filters by graph.visibility, so a stale value never exposes a post.
 */
async function authorPrivate(ctx: Ctx, authorId: string): Promise<number> {
  const a = await one<{ is_private: number }>(ctx.db.get("core"), "SELECT is_private FROM accounts WHERE id = ?", authorId);
  return a?.is_private ? 1 : 0;
}

/**
 * A post a Character wrote by itself (no acting human, so posted_by stays empty). It is never visible before the AI
 * check: with review off it is a draft waiting for the moderation.scan verdict (applyScan publishes it); with review
 * on it waits in the content queue as a draft planned for now, and approval hands it to the same check.
 */
export async function createGenerated(ctx: Ctx, authorId: string, input: { text: string; nsfw: boolean; review: boolean; replyTo?: string }): Promise<string> {
  const id = newId(ctx.now);
  // A comment: the same gate, under a post the Character can see.
  const rootId = input.replyTo ? await visiblePost(ctx, input.replyTo, authorId).then((parent) => parent.root_id ?? parent.id) : null;
  await run(
    ctx.db.get("content"),
    "INSERT INTO posts (id, author_id, kind, text, nsfw, reply_to, root_id, status, review, ai_status, publish_at, author_private, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)",
    id,
    authorId,
    input.replyTo ? "reply" : "post",
    input.text,
    input.nsfw ? 1 : 0,
    input.replyTo ?? null,
    rootId,
    input.review ? 1 : 0,
    input.review ? null : "pending",
    input.review ? ctx.now : null,
    await authorPrivate(ctx, authorId),
    ctx.now,
    ctx.now,
  );
  if (!input.review) await ctx.jobs.dispatch({ type: "moderation.scan", subject: "post", id });
  return id;
}

/**
 * Apply a moderation.scan verdict (the labels that crossed their thresholds; empty = pass) to a post.
 * - A gated draft (ai_status 'pending') is published on pass, or scheduled when planned for later; when blocked it
 *   stays a draft flagged with the labels and the Character's owner is notified.
 * - A published post that is blocked is taken down and filed as a report, so staff can restore false positives. The
 *   author (a Character's owner) of a blocked reply is told its comment was removed.
 * Every write is conditional on the state that was read, so a redelivered job changes nothing.
 */
export async function applyScan(ctx: Ctx, postId: string, labels: string[]): Promise<"published" | "scheduled" | "flagged" | "removed" | null> {
  const db = ctx.db.get("content");
  const p = await one<{ author_id: string; status: string; ai_status: string | null; publish_at: number | null; reply_to: string | null }>(
    db,
    "SELECT author_id, status, ai_status, publish_at, reply_to FROM posts WHERE id = ?",
    postId,
  );
  if (!p) return null;
  if (p.ai_status === "pending" && p.status === "draft") {
    if (labels.length) {
      const r = await run(db, "UPDATE posts SET ai_status = 'flagged', ai_labels = ?, updated_at = ? WHERE id = ? AND ai_status = 'pending'", JSON.stringify(labels), ctx.now, postId);
      if (!r.meta.changes) return null;
      const owner = (await accounts.byId(ctx, p.author_id))?.owner_id ?? p.author_id;
      await moderation.logBlock(ctx, "post", postId, owner, labels);
      await ctx.jobs.dispatch({ type: "notify", accountId: owner, kind: "post_flagged", actorId: p.author_id, subjectId: postId });
      return "flagged";
    }
    if (p.publish_at !== null && p.publish_at > ctx.now) {
      const r = await run(db, "UPDATE posts SET status = 'scheduled', ai_status = NULL, updated_at = ? WHERE id = ? AND status = 'draft' AND ai_status = 'pending'", ctx.now, postId);
      return r.meta.changes ? "scheduled" : null;
    }
    const r = await run(db, "UPDATE posts SET status = 'published', ai_status = NULL, created_at = ?, updated_at = ? WHERE id = ? AND status = 'draft' AND ai_status = 'pending'", ctx.now, ctx.now, postId);
    if (!r.meta.changes) return null;
    await afterPublish(ctx, postId, p.author_id, p.reply_to, { scanned: true });
    return "published";
  }
  if (p.status !== "published") return null;
  if (!labels.length) {
    if (!p.reply_to) await ctx.jobs.dispatch({ type: "recommend.index", subject: "post", id: postId });
    return null;
  }
  // The jobs Worker cannot reach CounterShard, so a reply's parent count is corrected in D1 directly (only if the
  // takedown changed a row); the shard only adds deltas on top.
  await batch(db, [
    stmt(db, "UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ? AND status = 'published'", ctx.now, postId),
    ...(p.reply_to ? [stmt(db, "UPDATE posts SET replies = MAX(replies - 1, 0) WHERE id = ? AND changes() = 1", p.reply_to)] : []),
    stmt(db, "INSERT INTO reports (id, reporter_id, subject, subject_id, reason, created_at) VALUES (?, ?, 'post', ?, ?, ?)", newId(ctx.now), moderation.SYSTEM_REPORTER, postId, `ai: ${labels.join(", ")}`.slice(0, 500), ctx.now),
  ]);
  await moderation.logBlock(ctx, "post", postId, p.author_id, labels);
  const jobs: Parameters<Ctx["jobs"]["dispatchMany"]>[0] = [{ type: "recommend.index", subject: "post", id: postId }];
  if (p.reply_to) {
    const owner = (await accounts.byId(ctx, p.author_id))?.owner_id ?? p.author_id;
    jobs.push({ type: "notify", accountId: owner, kind: "comment_flagged", actorId: "", subjectId: postId });
  }
  await ctx.jobs.dispatchMany(jobs);
  return "removed";
}

/**
 * Post-publish side effects, all asynchronous: fan-out, search, moderation, notifications, counters.
 * `scanned`: the text has just passed the AI check, so it is not scanned again.
 */
export async function afterPublish(ctx: Ctx, postId: string, authorId: string, replyTo: string | null, opts: { scanned?: boolean } = {}): Promise<void> {
  await run(ctx.db.get("core"), "UPDATE accounts SET posts = posts + 1 WHERE id = ?", authorId);
  const jobs: Parameters<Ctx["jobs"]["dispatchMany"]>[0] = [{ type: "search.index", postId }];
  if (!opts.scanned) jobs.push({ type: "moderation.scan", subject: "post", id: postId });
  if (replyTo) {
    await ctx.realtime.bumpCounter(replyTo, "replies", 1);
    const parent = await one<{ author_id: string }>(ctx.db.get("content"), "SELECT author_id FROM posts WHERE id = ?", replyTo);
    if (parent && parent.author_id !== authorId) {
      jobs.push({ type: "notify", accountId: parent.author_id, kind: "reply", actorId: authorId, subjectId: postId });
      jobs.push({ type: "recommend.signal", accountId: authorId, signal: "reply", subject: "post", id: replyTo });
    }
  } else {
    jobs.push({ type: "fanout.post", postId, authorId });
    // Recommended only once the text has passed the AI check (applyScan indexes the ones scanned after publishing).
    if (opts.scanned) jobs.push({ type: "recommend.index", subject: "post", id: postId });
  }
  await ctx.jobs.dispatchMany(jobs);
}

export async function remove(ctx: Ctx, actorId: string, postId: string): Promise<void> {
  const db = ctx.db.get("content");
  const p = await one<{ author_id: string; status: string; reply_to: string | null }>(db, "SELECT author_id, status, reply_to FROM posts WHERE id = ?", postId);
  if (!p) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  // Conditional on the status read, so only the delete that unpublishes a reply lowers its parent's count.
  const r = await run(db, "UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ? AND status = ?", ctx.now, postId, p.status);
  if (r.meta.changes && p.status === "published") {
    if (p.reply_to) await ctx.realtime.bumpCounter(p.reply_to, "replies", -1);
    await run(ctx.db.get("core"), "UPDATE accounts SET posts = MAX(posts - 1, 0), pinned_post_id = NULLIF(pinned_post_id, ?) WHERE id = ?", postId, p.author_id);
  }
  await ctx.jobs.dispatch({ type: "recommend.index", subject: "post", id: postId });
}

/**
 * Text edit of a published or scheduled post, a membership entitlement (tiers[n].editContent) of the acting account.
 * Search, topics (search.index diffs the hashtags) and moderation run again on the new text. Only edits of a
 * published post are marked: a scheduled post has not been seen yet.
 */
export async function edit(ctx: Ctx, actorId: string, postId: string, text: string): Promise<void> {
  const db = ctx.db.get("content");
  const p = await one<{ author_id: string; kind: PostRow["kind"]; media: string; status: string }>(db, "SELECT author_id, kind, media, status FROM posts WHERE id = ?", postId);
  if (!p || (p.status !== "published" && p.status !== "scheduled") || p.kind === "repost") throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  if (!(await entitlementsOf(ctx, actorId))?.editContent) throw new AppError("tier_required", "editing requires membership");
  if (!text.trim() && p.media === "[]") throw new AppError("bad_request", "empty post");
  await run(
    db,
    "UPDATE posts SET text = ?1, updated_at = ?2, edited_at = CASE WHEN status = 'published' THEN ?2 ELSE edited_at END WHERE id = ?3",
    text, ctx.now, postId,
  );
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
  if (post && post.author_id !== accountId) {
    await ctx.jobs.dispatchMany([
      { type: "notify", accountId: post.author_id, kind: post.root_id ? "comment_like" : "like", actorId: accountId, subjectId: postId },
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
 * Turn post IDs into views with at most 6 queries (posts, authors, visibility, my likes, my bookmarks, my content
 * filter: NSFW display, muted words, hidden kinds), all replica-safe.
 * Input order is preserved; removed posts and posts the viewer may not see (graph.visibility) are skipped. Lists also
 * drop authors the viewer blocked or muted; `direct` (one post, or the author's own profile) keeps them. Lists exclude
 * most of these in SQL already (author_private, graph.excludedAuthors) and go through collect(), so this filter is a
 * safety net for followers of private accounts, stale privacy flags and capped exclusion sets.
 */
export async function hydrate(ctx: Ctx, ids: string[], opts: { direct?: boolean } = {}): Promise<PostView[]> {
  if (!ids.length) return [];
  const db = ctx.db.get("content");
  const rows = await many<PostRow>(db, `SELECT ${COLS} FROM posts WHERE id IN (${placeholders(ids.length)}) AND status = 'published'`, ...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const viewer = ctx.viewer?.id;
  const [authors, vis, liked, saved, filter] = await Promise.all([
    accounts.summaries(ctx, rows.map((r) => r.author_id)),
    graph.visibility(ctx, rows.map((r) => r.author_id)),
    viewer ? many<{ post_id: string }>(db, `SELECT post_id FROM likes WHERE account_id = ? AND post_id IN (${placeholders(ids.length)})`, viewer, ...ids) : Promise.resolve([]),
    viewer ? many<{ post_id: string }>(db, `SELECT post_id FROM bookmarks WHERE account_id = ? AND post_id IN (${placeholders(ids.length)})`, viewer, ...ids) : Promise.resolve([]),
    accounts.contentFilter(ctx),
  ]);
  const likedSet = new Set(liked.map((r) => r.post_id));
  const savedSet = new Set(saved.map((r) => r.post_id));
  const out: PostView[] = [];
  for (const id of ids) {
    const r = byId.get(id);
    const author = r && authors.get(r.author_id);
    if (!r || !author || vis.hidden.has(r.author_id) || (!opts.direct && vis.filtered.has(r.author_id))) continue;
    const media = mediaViews(ctx, r.media);
    // The viewer's own posts and their Characters' are never filtered; opened directly, only the NSFW age gate applies.
    const mine = !!viewer && (r.author_id === viewer || author.creator?.id === viewer);
    if (!mine && (opts.direct ? !!r.nsfw && filter.nsfw === "hide" : accounts.filteredPost(filter, { text: r.text, nsfw: !!r.nsfw, byCharacter: author.kind === "character", video: media.some((m) => m.kind === "video") }))) continue;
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
      editedAt: r.edited_at ? new Date(r.edited_at).toISOString() : null,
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

/** A candidate row of a list: the post and the cursor that resumes the list right after it */
export interface Candidate {
  id: string;
  key: Array<string | number>;
}

/** Extra reads collect() may make when hydrate drops rows */
const TOP_UPS = 2;

/**
 * Page a post list so it comes back full whenever more rows exist. `read(after, n)` returns up to n candidates after
 * the decoded cursor (null = from the start); they are hydrated, and while the page is short and the source has more,
 * it reads again after the last candidate, at most TOP_UPS times. The cursor is the last candidate read, not the last
 * item returned, so rows dropped as invisible are never read twice. Sources should exclude what they can in SQL, so
 * the extra reads stay rare.
 */
export async function collect(
  ctx: Ctx,
  read: (after: string[] | null, n: number) => Promise<Candidate[]>,
  cursor: string | undefined,
  limit: number,
  opts: { direct?: boolean } = {},
): Promise<Page<PostView>> {
  const items: PostView[] = [];
  let after = decodeCursor(cursor);
  for (let round = 0; round <= TOP_UPS; round++) {
    const need = limit - items.length;
    const rows = await read(after, need + 1);
    const take = rows.slice(0, need);
    items.push(...(await hydrate(ctx, take.map((r) => r.id), opts)));
    if (rows.length <= need) return { items, next: null };
    after = take[take.length - 1]!.key.map(String);
    if (items.length >= limit) break;
  }
  return { items, next: after ? encodeCursor(after) : null };
}

/**
 * SQL filter of a public list on alias p: published, not by a private author, not by an author in the JSON array from
 * graph.excludedAuthors (bound once, as the next parameter).
 */
export const PUBLIC_POSTS = "p.status = 'published' AND p.author_private = 0 AND p.author_id NOT IN (SELECT value FROM json_each(?))";

/** Profile "Posts" tab; private_account / not_found when the viewer may not see the author */
export async function byAuthor(ctx: Ctx, authorId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  await graph.assertCanView(ctx, authorId);
  const db = ctx.db.get("content");
  return collect(
    ctx,
    async (c, n) =>
      (await many<{ id: string }>(db, `SELECT id FROM posts WHERE author_id = ? AND status = 'published' AND kind <> 'reply' ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`, ...(c ? [authorId, c[0], n] : [authorId, n]))).map(
        (r) => ({ id: r.id, key: [r.id] }),
      ),
    cursor,
    limit,
    { direct: true },
  );
}

/**
 * Replies under a post the viewer may see. Blocked and muted authors are excluded in SQL; replies by private authors
 * are left to hydrate, because the viewer may follow them.
 */
export async function replies(ctx: Ctx, postId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  await visiblePost(ctx, postId, ctx.viewer?.id ?? null);
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx);
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string }>(
          db,
          `SELECT id FROM posts WHERE reply_to = ? AND status = 'published' AND author_id NOT IN (SELECT value FROM json_each(?)) ${c ? "AND id > ?" : ""} ORDER BY id LIMIT ?`,
          ...(c ? [postId, ex, c[0], n] : [postId, ex, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.id] })),
    cursor,
    limit,
  );
}

/**
 * Profile "Likes" tab: gated by the liker's privacy and their "private likes" setting, then each post by its author's. Removed posts and blocked or
 * muted authors are dropped in SQL; private authors are left to hydrate. Cursor = (liked at, post id)
 */
export async function likedBy(ctx: Ctx, accountId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const rel = await graph.assertCanView(ctx, accountId);
  if (!rel.manages && (await one<{ likes_private: number }>(ctx.db.get("core"), "SELECT likes_private FROM accounts WHERE id = ?", accountId))?.likes_private) throw new AppError("likes_private");
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx);
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string; created_at: number }>(
          db,
          `SELECT l.post_id AS id, l.created_at FROM likes l INDEXED BY likes_account_time JOIN posts p ON p.id = l.post_id
            WHERE l.account_id = ? AND p.status = 'published' AND p.author_id NOT IN (SELECT value FROM json_each(?))
              ${c ? "AND (l.created_at, l.post_id) < (?, ?)" : ""} ORDER BY l.created_at DESC, l.post_id DESC LIMIT ?`,
          ...(c ? [accountId, ex, Number(c[0]), c[1], n] : [accountId, ex, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.created_at, r.id] })),
    cursor,
    limit,
  );
}

/** Own profile "Bookmarks" tab, newest first. Cursor = (saved at, post id) */
export async function bookmarks(ctx: Ctx, accountId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx, accountId);
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string; created_at: number }>(
          db,
          `SELECT b.post_id AS id, b.created_at FROM bookmarks b INDEXED BY bookmarks_account_time JOIN posts p ON p.id = b.post_id
            WHERE b.account_id = ? AND p.status = 'published' AND p.author_id NOT IN (SELECT value FROM json_each(?))
              ${c ? "AND (b.created_at, b.post_id) < (?, ?)" : ""} ORDER BY b.created_at DESC, b.post_id DESC LIMIT ?`,
          ...(c ? [accountId, ex, Number(c[0]), c[1], n] : [accountId, ex, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.created_at, r.id] })),
    cursor,
    limit,
  );
}

/** Pin a published top-level post to its author's profile (replacing the pinned one), or unpin it. */
export async function pin(ctx: Ctx, actorId: string, postId: string, on: boolean): Promise<void> {
  const p = await one<{ author_id: string; kind: PostRow["kind"]; status: string }>(ctx.db.get("content"), "SELECT author_id, kind, status FROM posts WHERE id = ?", postId);
  if (!p || p.status !== "published" || p.kind === "reply") throw new AppError("not_found");
  if (!(await accounts.canConfigure(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  const core = ctx.db.get("core");
  if (on) await run(core, "UPDATE accounts SET pinned_post_id = ?, updated_at = ? WHERE id = ?", postId, ctx.now, p.author_id);
  else await run(core, "UPDATE accounts SET pinned_post_id = NULL, updated_at = ? WHERE id = ? AND pinned_post_id = ?", ctx.now, p.author_id, postId);
}

/** Whether the recipient's content filter drops a reply notification (muted words, hidden kinds, NSFW). */
export async function notificationFiltered(ctx: Ctx, recipientId: string, kind: string, actorId: string, subjectId: string): Promise<boolean> {
  if (kind !== "reply") return false;
  const filter = await accounts.contentFilter(ctx, recipientId);
  if (!filter.words.length && !filter.kinds.size && filter.nsfw !== "hide") return false;
  const [post, actor] = await Promise.all([
    one<{ text: string; nsfw: number; media: string }>(ctx.db.get("content"), "SELECT text, nsfw, media FROM posts WHERE id = ?", subjectId),
    one<{ kind: string }>(ctx.db.get("core"), "SELECT kind FROM accounts WHERE id = ?", actorId),
  ]);
  if (!post) return false;
  return accounts.filteredPost(filter, { text: post.text, nsfw: !!post.nsfw, byCharacter: actor?.kind === "character", video: (JSON.parse(post.media) as StoredMedia[]).some((m) => m.kind === "video") });
}

/**
 * Trending by score (recomputed by a cron job), for anonymous viewers and as the recommender's fallback. Public: no
 * private authors, not even followed ones. Boosted posts are left out (bought reach is only shown in labeled promoted
 * slots) and so is NSFW, since an anonymous viewer has no verified age. Cursor = (score, id)
 */
export async function trending(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx);
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string; score: number }>(
          db,
          `SELECT p.id, p.score FROM posts p INDEXED BY posts_trending WHERE ${PUBLIC_POSTS} AND p.kind IN ('post', 'quote')
            AND p.nsfw = 0 AND (p.boost_until IS NULL OR p.boost_until <= ?) ${c ? "AND (p.score, p.id) < (?, ?)" : ""} ORDER BY p.score DESC, p.id DESC LIMIT ?`,
          ...(c ? [ex, ctx.now, Number(c[0]), c[1], n] : [ex, ctx.now, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.score, r.id] })),
    cursor,
    limit,
  );
}

/** Public post search, best match first; exclusions are applied inside the ranked query so the result is full */
export async function search(ctx: Ctx, q: string, limit: number): Promise<PostView[]> {
  const match = ftsQuery(q);
  if (!match) return [];
  const ex = await graph.excludedAuthors(ctx);
  const rows = await many<{ id: string }>(
    ctx.db.get("content"),
    `SELECT p.id FROM posts_fts JOIN posts p ON p.rowid = posts_fts.rowid WHERE posts_fts MATCH ? AND ${PUBLIC_POSTS} ORDER BY posts_fts.rank LIMIT ?`,
    match,
    ex,
    limit,
  );
  return hydrate(ctx, rows.map((r) => r.id));
}

export async function boost(ctx: Ctx, accountId: string, postId: string, hours: number): Promise<void> {
  const db = ctx.db.get("content");
  const p = await one<{ boost_until: number | null }>(db, "SELECT boost_until FROM posts WHERE id = ? AND status = 'published'", postId);
  if (!p) throw new AppError("not_found");
  const base = Math.max(p.boost_until ?? 0, ctx.now);
  await run(db, "UPDATE posts SET boost_until = ? WHERE id = ?", base + hours * 3600_000, postId);
  void accountId;
}

// Content queue: scheduled posts, drafts, generated drafts waiting for review, and generated drafts in (or blocked by)
// the AI check.

interface QueueRow {
  id: string;
  author_id: string;
  text: string;
  media: string;
  nsfw: number;
  status: "scheduled" | "draft" | "published";
  review: number;
  ai_status: "pending" | "flagged" | null;
  ai_labels: string | null;
  publish_at: number | null;
  reply_to: string | null;
  created_at: number;
}

const QUEUE_COLS = "id, author_id, text, media, nsfw, status, review, ai_status, ai_labels, publish_at, reply_to, created_at";

/**
 * One queue tab for the given authors (the caller has checked the viewer manages them).
 * Pending review is first in, first out; scheduled is by planned time; drafts and published are newest first.
 */
export async function queue(ctx: Ctx, authorIds: string[], tab: QueueTab, cursor: string | undefined, limit: number): Promise<Page<QueueItem>> {
  if (!authorIds.length) return { items: [], next: null };
  const c = decodeCursor(cursor);
  const authors = `author_id IN (SELECT value FROM json_each(?))`;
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
  const rows = await many<QueueRow>(ctx.db.get("content"), sql, JSON.stringify(authorIds), ...args, limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const people = await accounts.summaries(ctx, page.map((r) => r.author_id));
  const items = page.flatMap((r): QueueItem[] => {
    const author = people.get(r.author_id);
    if (!author) return [];
    const at = r.status === "published" ? r.created_at : r.publish_at;
    return [
      {
        id: r.id,
        author,
        text: r.text,
        media: mediaViews(ctx, r.media),
        nsfw: !!r.nsfw,
        status: r.status,
        review: !!r.review,
        ai: r.ai_status ? { status: r.ai_status, labels: r.ai_labels ? (JSON.parse(r.ai_labels) as string[]) : [] } : null,
        publishAt: at === null ? null : new Date(at).toISOString(),
      },
    ];
  });
  const next = rows.length > limit && last ? encodeCursor(tab === "scheduled" ? [last.publish_at ?? 0, last.id] : [last.id]) : null;
  return { items, next };
}

/** Generated drafts waiting for review, per author */
export async function pendingCounts(ctx: Ctx, authorIds: string[]): Promise<Map<string, number>> {
  if (!authorIds.length) return new Map();
  const rows = await many<{ author_id: string; n: number }>(
    ctx.db.get("content"),
    `SELECT author_id, COUNT(*) AS n FROM posts WHERE author_id IN (SELECT value FROM json_each(?)) AND status = 'draft' AND review = 1 GROUP BY author_id`,
    JSON.stringify(authorIds),
  );
  return new Map(rows.map((r) => [r.author_id, r.n]));
}

/** Generated drafts not yet live, per author: waiting for review, in the AI check, or flagged by it */
export async function backlogCounts(ctx: Ctx, authorIds: string[]): Promise<Map<string, number>> {
  if (!authorIds.length) return new Map();
  const rows = await many<{ author_id: string; n: number }>(
    ctx.db.get("content"),
    `SELECT author_id, COUNT(*) AS n FROM posts WHERE author_id IN (SELECT value FROM json_each(?)) AND status = 'draft' AND (review = 1 OR ai_status IS NOT NULL) GROUP BY author_id`,
    JSON.stringify(authorIds),
  );
  return new Map(rows.map((r) => [r.author_id, r.n]));
}

async function queued(ctx: Ctx, actorId: string, postId: string): Promise<QueueRow> {
  // A stale replica read is harmless: every write below is conditional on the queued status.
  const p = await one<QueueRow>(ctx.db.get("content"), `SELECT ${QUEUE_COLS} FROM posts WHERE id = ? AND status IN ('scheduled', 'draft')`, postId);
  if (!p) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  // The verdict applies to the text that was sent for checking.
  if (p.ai_status === "pending") throw new AppError("conflict", "AI check in progress");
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
  const r = await run(
    ctx.db.get("content"),
    `UPDATE posts SET ${sets.join(", ")}, updated_at = ? WHERE id = ? AND status IN ('scheduled', 'draft') AND ai_status IS NOT 'pending'`,
    ...vals,
    ctx.now,
    postId,
  );
  if (!r.meta.changes) throw new AppError("conflict", "already published");
}

export type ReleaseStatus = "published" | "scheduled" | "checking";

/**
 * Approve a draft or publish a queued post. A future planned time schedules it (unless immediately is set);
 * otherwise it is published now. Generated drafts (waiting for review, or flagged by the AI) go to the AI check
 * instead ("checking"), and applyScan publishes or schedules them on pass. Conditional on the queued status, so a
 * concurrent cron run or a second operator cannot publish it twice.
 */
export async function release(ctx: Ctx, actorId: string, postId: string, immediately: boolean): Promise<ReleaseStatus> {
  return releaseRow(ctx, await queued(ctx, actorId, postId), immediately);
}

type ReleaseRow = Pick<QueueRow, "id" | "author_id" | "publish_at" | "reply_to" | "review" | "ai_status">;

async function releaseRow(ctx: Ctx, p: ReleaseRow, immediately: boolean): Promise<ReleaseStatus> {
  const db = ctx.db.get("content");
  if (p.review || p.ai_status === "flagged") {
    const r = await run(
      db,
      "UPDATE posts SET status = 'draft', review = 0, ai_status = 'pending', ai_labels = NULL, publish_at = ?, updated_at = ? WHERE id = ? AND status IN ('scheduled', 'draft') AND ai_status IS NOT 'pending'",
      immediately ? null : p.publish_at,
      ctx.now,
      p.id,
    );
    if (!r.meta.changes) throw new AppError("conflict", "already published");
    await ctx.jobs.dispatch({ type: "moderation.scan", subject: "post", id: p.id });
    return "checking";
  }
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
  const rows = await many<ReleaseRow>(
    ctx.db.get("content"),
    `SELECT id, author_id, publish_at, reply_to, review, ai_status FROM posts WHERE author_id IN (SELECT value FROM json_each(?)) AND status = 'draft' AND review = 1 ORDER BY id LIMIT ?`,
    JSON.stringify(authorIds),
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

/**
 * Cron: publish scheduled posts that are due. Returns how many were published. Generated posts reach 'scheduled'
 * only after passing the AI check (gated ones stay 'draft'), so nothing here bypasses it.
 */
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

/** Rows the posts.privacy job rewrites per run */
export const PRIVACY_CHUNK = 500;

/**
 * posts.privacy job: copy the author's current privacy onto their posts, one bounded UPDATE per run. Reads the account
 * on the primary, so jobs from several quick toggles all converge on the latest value whatever order they run in.
 * Returns true when more rows remain (the caller enqueues the job again).
 */
export async function syncAuthorPrivacy(ctx: Ctx, authorId: string, chunk = PRIVACY_CHUNK): Promise<boolean> {
  const a = await one<{ is_private: number }>(ctx.db.primary("core"), "SELECT is_private FROM accounts WHERE id = ?", authorId);
  if (!a) return false;
  const r = await run(
    ctx.db.get("content"),
    "UPDATE posts SET author_private = ?1 WHERE rowid IN (SELECT rowid FROM posts INDEXED BY posts_author_privacy WHERE author_id = ?2 AND author_private <> ?1 LIMIT ?3)",
    a.is_private ? 1 : 0,
    authorId,
    chunk,
  );
  return r.meta.changes >= chunk;
}
export { fanInThreshold, following } from "./following.ts";
