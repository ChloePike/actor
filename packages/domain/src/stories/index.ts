import type { Page, StoryAnswerView, StoryOverlay, StoryOverlayInput, StoryQuotaView, StoryReelView, StoryRingView, StoryView, StoryViewerView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, many, one, placeholders, stmt } from "@app/db";
import * as moderation from "../moderation/index.ts";
import * as accounts from "../accounts/index.ts";
import * as commerce from "../commerce/index.ts";
import type { TierEntitlements } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as creator from "../creator/index.ts";
import * as graph from "../graph/index.ts";
import * as posts from "../posts/index.ts";
import { access, DAY, hlsPrefix, mediaView, STORY_SELECT, storyViews, tippable, type StoredMedia, type StoryRow } from "./shared.ts";
import { useSound } from "./sounds.ts";

export { hlsPrefix };

export { createHighlight, deleteHighlight, highlightReel, highlights, reorderHighlights, updateHighlight } from "./highlights.ts";
export { library } from "./library.ts";
export { createOfficialSound, createSound, editOfficialSound, isOfficialSound, officialSounds, sound, soundCards, soundLimits, soundList, soundStories, useSound } from "./sounds.ts";

/** Daily cap from the poster's tier; the window is the last 24 hours, not the calendar day. */
export async function quota(ctx: Ctx, authorId: string): Promise<StoryQuotaView> {
  const [tiers, ttlHours, used] = await Promise.all([
    ctx.config.get<Record<string, TierEntitlements>>("tiers", {}),
    ctx.config.get<number>("story.ttl_hours", 24),
    one<{ n: number }>(ctx.db.get("content"), "SELECT COUNT(*) AS n FROM stories WHERE author_id = ? AND created_at > ?", authorId, ctx.now - DAY),
  ]);
  return { limit: tiers[String(ctx.viewer?.tier ?? 0)]?.storiesPerDay ?? 1, used: used?.n ?? 0, ttlHours };
}

/**
 * Post a story, limited per day by subscription tier (free tier: 1). A new upload is claimed for this Story in the
 * media registry, so a key that was not issued to the actor, or that another Story already uses, is refused; the
 * Story then owns the object and deletes it when it goes. A library pick reuses one of the actor's earlier uploads
 * that no Story or message owns (post images, avatars, unattached uploads) without claiming it, so it outlives the Story.
 * A sound is checked by sounds.useSound and its use counted in the insert batch.
 */
export async function create(
  ctx: Ctx,
  actorId: string,
  input: { authorId: string; media?: Omit<StoredMedia, "hls" | "poster">; library?: string; post?: string; overlays?: StoryOverlayInput[]; nsfw: boolean; sound?: { id: string; startMs: number } },
): Promise<string> {
  if (!(await accounts.canManage(ctx, actorId, input.authorId))) throw new AppError("forbidden");
  const maxSeconds = await ctx.config.get<number>("story.max_video_seconds", 60);
  const tooLong = (ms: number | undefined | null) => ms != null && ms > maxSeconds * 1000;
  const db = ctx.db.get("content");
  let media: StoredMedia;
  // A shared post: its picture under a card of the post, which the Story does not own (like a library pick)
  const shared = input.post !== undefined ? await posts.storyCard(ctx, input.post, actorId) : null;
  if (shared) {
    media = { key: shared.media.key, kind: "image", width: shared.media.width, height: shared.media.height };
  } else if (input.library !== undefined) {
    const m = await one<{ kind: string; width: number | null; height: number | null; duration_ms: number | null; hls_key: string | null }>(
      db,
      "SELECT kind, width, height, duration_ms, hls_key FROM media WHERE key = ? AND owner_id = ? AND ref IS NULL AND status = 'ready' AND (moderation IS NULL OR moderation = 'ok') AND kind IN ('image', 'video')",
      input.library,
      actorId,
    );
    if (!m) throw new AppError("not_found");
    if (m.kind === "video" && (!m.hls_key || tooLong(m.duration_ms))) throw new AppError("story_video_too_long", undefined, { seconds: maxSeconds });
    media = {
      key: input.library,
      kind: m.kind as "image" | "video",
      width: m.width ?? 0,
      height: m.height ?? 0,
      durationMs: m.duration_ms ?? undefined,
      ...(m.kind === "video" ? { hls: m.hls_key!, poster: `${hlsPrefix(input.library)}/poster.jpg` } : {}),
    };
  } else if (input.media) {
    // Upload keys are namespaced by uploader (see media.requestUpload); only your own uploads can be posted.
    if (!input.media.key.startsWith(`u/${actorId}/`)) throw new AppError("forbidden");
    const { key, kind, width, height, durationMs } = input.media;
    // The client's duration is only a first check; the transcode job enforces the cap on the real duration.
    if (kind === "video" && tooLong(durationMs)) throw new AppError("story_video_too_long", undefined, { seconds: maxSeconds });
    media = { key, kind, width, height, durationMs };
  } else throw new AppError("bad_request");
  const overlays = await resolveOverlays(ctx, input.authorId, input.overlays ?? []);
  if (shared) overlays.push({ type: "post", postId: input.post!, username: shared.username, displayName: shared.displayName, text: shared.text, x: 0.5, y: 0.5, scale: 1, rotation: 0 });
  const claims = input.library === undefined && !shared;
  const poll = overlays.find((o) => o.type === "poll");
  const q = await quota(ctx, input.authorId);
  if (q.used >= q.limit) throw new AppError("story_limit", "daily story limit reached", { limit: q.limit });
  const countUse = input.sound ? [await useSound(ctx, actorId, input.sound.id, input.sound.startMs)] : [];
  const id = newId(ctx.now);
  const insert = stmt(
    db,
    `INSERT INTO stories (id, author_id, posted_by, media, nsfw, overlays, poll_counts, sound_id, sound_start_ms, expires_at, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${claims ? "WHERE changes() = 1" : ""}`,
    id,
    input.authorId,
    actorId === input.authorId ? null : actorId,
    JSON.stringify(media),
    input.nsfw || !!shared?.nsfw ? 1 : 0,
    overlays.length ? JSON.stringify(overlays) : null,
    poll ? JSON.stringify(poll.options.map(() => 0)) : null,
    input.sound?.id ?? null,
    input.sound?.startMs ?? null,
    ctx.now + q.ttlHours * 3600_000,
    ctx.now,
  );
  if (claims) {
    const [, inserted] = await batch(db, [stmt(db, "UPDATE media SET ref = ? WHERE key = ? AND owner_id = ? AND kind = ? AND ref IS NULL", `story:${id}`, media.key, actorId, media.kind), insert, ...countUse]);
    if (!inserted?.meta.changes) throw new AppError("media_in_use");
  } else await batch(db, [insert, ...countUse]);
  const mentioned = [...(await accounts.mentionable(ctx, input.authorId, overlays.flatMap((o) => (o.type === "mention" && o.accountId !== input.authorId ? [o.accountId] : []))))];
  if (mentioned.length) await ctx.jobs.dispatchMany(mentioned.map((accountId) => ({ type: "notify" as const, accountId, kind: "story_mention", actorId: input.authorId, subjectId: id })));
  return id;
}

/**
 * Mentions are stored with the account they name; an unknown username is refused. A shared answer is copied from
 * one of the author's own Q&A answers that the AI check has not hidden, without the answerer.
 */
async function resolveOverlays(ctx: Ctx, authorId: string, input: StoryOverlayInput[]): Promise<StoryOverlay[]> {
  return Promise.all(
    input.map(async (o): Promise<StoryOverlay> => {
      if (o.type === "answer") {
        const { storyId, responderId, x, y, scale, rotation } = o;
        const a = await one<{ text: string; overlays: string | null }>(
          ctx.db.get("content"),
          "SELECT a.text, s.overlays FROM story_answers a JOIN stories s ON s.id = a.story_id WHERE a.story_id = ? AND a.responder_id = ? AND a.removed_at IS NULL AND s.author_id = ?",
          storyId,
          responderId,
          authorId,
        );
        const question = a?.overlays ? (JSON.parse(a.overlays) as StoryOverlay[]).find((q) => q.type === "question") : undefined;
        if (!a || !question) throw new AppError("not_found");
        return { type: "answer", prompt: question.prompt, text: a.text, x, y, scale, rotation };
      }
      if (o.type === "post") throw new AppError("bad_request");
      if (o.type !== "mention") return o;
      const a = await accounts.byUsername(ctx, o.username.replace(/^@/, ""));
      if (!a || a.status !== "active" || !a.username) throw new AppError("not_found", "unknown mention");
      return { ...o, username: a.username, accountId: a.id };
    }),
  );
}

/** Story bar: followed accounts with live stories, unseen first. Accounts the viewer may not see, blocked or muted are left out. */
export async function rings(ctx: Ctx, followeeIds: string[]): Promise<StoryRingView[]> {
  if (!followeeIds.length) return [];
  const candidates = followeeIds.slice(0, 100);
  const vis = await graph.visibility(ctx, candidates);
  const ids = candidates.filter((id) => !vis.hidden.has(id) && !vis.filtered.has(id));
  if (!ids.length) return [];
  const db = ctx.db.get("content");
  const viewer = ctx.viewer?.id ?? "";
  const rows = await many<{ author_id: string; total: number; seen: number }>(
    db,
    `SELECT s.author_id, COUNT(*) AS total, COUNT(v.viewer_id) AS seen
       FROM stories s LEFT JOIN story_views v ON v.story_id = s.id AND v.viewer_id = ?
      WHERE s.author_id IN (SELECT value FROM json_each(?)) AND s.expires_at > ? AND s.removed_at IS NULL
      GROUP BY s.author_id`,
    viewer,
    JSON.stringify(ids),
    ctx.now,
  );
  const summaries = await accounts.summaries(ctx, rows.map((r) => r.author_id));
  return rows
    .map((r) => ({ account: summaries.get(r.author_id)!, total: r.total, unseen: r.total - r.seen }))
    .filter((r) => r.account)
    .sort((a, b) => Number(b.unseen > 0) - Number(a.unseen > 0));
}

/** Profile avatar ring: the author's live Stories and how many the viewer has not seen; null when there is nothing to show. */
export async function ringOf(ctx: Ctx, author: { id: string; is_private: number }): Promise<{ total: number; unseen: number } | null> {
  const [allowed, row] = await Promise.all([
    access(ctx, author.id),
    one<{ total: number; seen: number }>(
      ctx.db.get("content"),
      `SELECT COUNT(*) AS total, COUNT(v.viewer_id) AS seen
         FROM stories s LEFT JOIN story_views v ON v.story_id = s.id AND v.viewer_id = ?
        WHERE s.author_id = ? AND s.expires_at > ? AND s.removed_at IS NULL`,
      ctx.viewer?.id ?? "",
      author.id,
      ctx.now,
    ),
  ]);
  if (!allowed || !row?.total) return null;
  return { total: row.total, unseen: row.total - row.seen };
}

/** One account's live stories for the viewer, oldest first, with per-story seen state. */
export async function reel(ctx: Ctx, username: string): Promise<StoryReelView> {
  const author = await accounts.byUsername(ctx, username);
  if (!author) throw new AppError("not_found");
  const allowed = await access(ctx, author.id);
  if (!allowed) throw new AppError("not_found");
  const { canManage } = allowed;
  const viewer = ctx.viewer?.id ?? "";
  const [summaries, rows, tips] = await Promise.all([
    accounts.summaries(ctx, [author.id]),
    many<StoryRow>(ctx.db.get("content"), `${STORY_SELECT} WHERE s.author_id = ? AND s.expires_at > ? AND s.removed_at IS NULL ORDER BY s.id LIMIT 100`, viewer, viewer, viewer, author.id, ctx.now),
    tippable(ctx, author.id, canManage),
  ]);
  const account = summaries.get(author.id);
  if (!account) throw new AppError("not_found");
  return { account, items: await storyViews(ctx, rows, canManage), canManage, tippable: tips };
}

/**
 * Record a view once per viewer. The view counter only moves when the insert happened (changes() = 1,
 * same batch, so the same connection) and the viewer is not the author.
 */
export async function markSeen(ctx: Ctx, viewerId: string, storyId: string): Promise<void> {
  const db = ctx.db.get("content");
  await batch(db, [
    stmt(db, "INSERT OR IGNORE INTO story_views (story_id, viewer_id, created_at) SELECT id, ?, ? FROM stories WHERE id = ? AND expires_at > ? AND removed_at IS NULL", viewerId, ctx.now, storyId, ctx.now),
    stmt(db, "UPDATE stories SET views = views + 1 WHERE id = ? AND author_id <> ? AND changes() = 1", storyId, viewerId),
  ]);
}

/** Who viewed a Story, most recent first; managers of the author only. The author's own view is left out. */
export async function viewers(ctx: Ctx, actorId: string, storyId: string, cursor: string | undefined, limit: number): Promise<Page<StoryViewerView>> {
  const db = ctx.db.get("content");
  const s = await one<{ author_id: string }>(db, "SELECT author_id FROM stories WHERE id = ?", storyId);
  if (!s) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, s.author_id))) throw new AppError("forbidden");
  const c = decodeCursor(cursor);
  const rows = await many<{ viewer_id: string; created_at: number; liked: number; replied: number; reaction: string | null }>(
    db,
    `SELECT viewer_id, created_at, liked, replied, reaction FROM story_views INDEXED BY story_views_recent
      WHERE story_id = ? AND viewer_id <> ? ${c ? "AND (created_at, viewer_id) < (?, ?)" : ""}
      ORDER BY created_at DESC, viewer_id DESC LIMIT ?`,
    storyId,
    s.author_id,
    ...(c ? [Number(c[0]), c[1], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const summaries = await accounts.summaries(ctx, page.map((r) => r.viewer_id));
  return {
    items: page.flatMap((r) => {
      const account = summaries.get(r.viewer_id);
      return account ? [{ account, viewedAt: new Date(r.created_at).toISOString(), liked: !!r.liked, replied: !!r.replied, reaction: r.reaction }] : [];
    }),
    next: rows.length > limit && last ? encodeCursor([last.created_at, last.viewer_id]) : null,
  };
}

export async function remove(ctx: Ctx, actorId: string, storyId: string): Promise<void> {
  const s = await one<{ author_id: string }>(ctx.db.get("content"), "SELECT author_id FROM stories WHERE id = ?", storyId);
  if (!s) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, s.author_id))) throw new AppError("forbidden");
  await purge(ctx, [storyId]);
}


/**
 * Delete Stories with their views, votes, answers and Highlight entries and the uploads they claimed, in one batch. A
 * Highlight left without Stories goes too. The R2 objects (the upload and, for videos, its HLS output) are deleted by
 * a media.delete job.
 */
export async function purge(ctx: Ctx, storyIds: string[]): Promise<void> {
  if (!storyIds.length) return;
  const db = ctx.db.get("content");
  const ids = placeholders(storyIds.length);
  const refs = storyIds.map((id) => `story:${id}`);
  const media = await many<{ key: string; kind: string }>(db, `SELECT key, kind FROM media WHERE ref IN (${ids})`, ...refs);
  await batch(db, [
    stmt(
      db,
      `DELETE FROM highlights WHERE id IN (SELECT highlight_id FROM highlight_items WHERE story_id IN (${ids}))
         AND NOT EXISTS (SELECT 1 FROM highlight_items x WHERE x.highlight_id = highlights.id AND x.story_id NOT IN (${ids}))`,
      ...storyIds,
      ...storyIds,
    ),
    stmt(db, `UPDATE highlights SET cover_story_id = NULL WHERE cover_story_id IN (${ids})`, ...storyIds),
    stmt(db, `DELETE FROM highlight_items WHERE story_id IN (${ids})`, ...storyIds),
    stmt(db, `DELETE FROM story_poll_votes WHERE story_id IN (${ids})`, ...storyIds),
    stmt(db, `DELETE FROM story_answers WHERE story_id IN (${ids})`, ...storyIds),
    stmt(db, `DELETE FROM story_views WHERE story_id IN (${ids})`, ...storyIds),
    stmt(db, `DELETE FROM stories WHERE id IN (${ids})`, ...storyIds),
    stmt(db, `DELETE FROM media WHERE ref IN (${ids})`, ...refs),
  ]);
  if (media.length) await ctx.jobs.dispatch({ type: "media.delete", keys: media.map((m) => m.key), prefixes: media.filter((m) => m.kind === "video").map((m) => `${hlsPrefix(m.key)}/`) });
}

/**
 * Expiry sweep for the cron: purges Stories that expired more than a day ago (the reel already hides them; the grace
 * keeps a slow transcode from writing into the prefix of a Story that is already gone). Stories pinned in a Highlight
 * are not in the expiry index and are kept with their media. One call is one batch,
 * sized by the stored view counts so it deletes roughly at most maxViews view rows; `more` tells the caller to loop.
 */
export async function sweepExpired(ctx: Ctx, opts: { maxStories?: number; maxViews?: number } = {}): Promise<{ purged: number; more: boolean }> {
  const maxStories = opts.maxStories ?? 100;
  const maxViews = opts.maxViews ?? 20_000;
  const rows = await many<{ id: string; views: number }>(
    ctx.db.get("content"),
    "SELECT id, views FROM stories INDEXED BY stories_expiry WHERE pinned = 0 AND expires_at < ? ORDER BY expires_at LIMIT ?",
    ctx.now - DAY,
    maxStories,
  );
  const ids: string[] = [];
  let views = 0;
  for (const r of rows) {
    if (ids.length && views + r.views > maxViews) break;
    ids.push(r.id);
    views += r.views;
  }
  await purge(ctx, ids);
  return { purged: ids.length, more: ids.length < rows.length || rows.length === maxStories };
}

/**
 * Called once transcoding reports the real duration. A Story video over the cap is removed rather than trimmed:
 * browsers without native HLS play the original upload, so trimming only the HLS output would not cap playback.
 * The poster is told why. Returns whether the Story was removed.
 */
export async function enforceVideoCap(ctx: Ctx, storyId: string, durationMs: number): Promise<boolean> {
  const maxSeconds = await ctx.config.get<number>("story.max_video_seconds", 60);
  // One second of slack: the container's probe and the browser can round the same file differently.
  if (durationMs <= maxSeconds * 1000 + 1000) return false;
  const s = await one<{ author_id: string; posted_by: string | null }>(ctx.db.get("content"), "SELECT author_id, posted_by FROM stories WHERE id = ?", storyId);
  if (!s) return false;
  await purge(ctx, [storyId]);
  await ctx.jobs.dispatch({ type: "notify", accountId: s.posted_by ?? s.author_id, kind: "story_too_long", actorId: "", subjectId: storyId });
  return true;
}

/** The Story that claimed an upload, if any */
export async function byMedia(ctx: Ctx, key: string): Promise<{ id: string; authorId: string; postedBy: string | null } | null> {
  const s = await one<{ id: string; author_id: string; posted_by: string | null }>(
    ctx.db.get("content"),
    "SELECT s.id, s.author_id, s.posted_by FROM media m JOIN stories s ON s.id = substr(m.ref, 7) WHERE m.key = ? AND m.ref LIKE 'story:%'",
    key,
  );
  return s && { id: s.id, authorId: s.author_id, postedBy: s.posted_by };
}

interface Target { author_id: string; media: string; nsfw: number; overlays: string | null; poll_counts: string | null; canManage: boolean }

/**
 * A Story the viewer can like, vote on, answer, react to, tip or reply to: visible to them, not taken down, and live
 * or kept in a Highlight. Not their own.
 */
async function target(ctx: Ctx, viewerId: string, storyId: string): Promise<Target> {
  const s = await one<Omit<Target, "canManage"> & { expires_at: number; pinned: number; removed_at: number | null }>(
    ctx.db.get("content"),
    "SELECT author_id, media, nsfw, overlays, poll_counts, expires_at, pinned, removed_at FROM stories WHERE id = ?",
    storyId,
  );
  const allowed = s && s.removed_at === null && (s.expires_at > ctx.now || s.pinned) ? await access(ctx, s.author_id) : null;
  if (!s || !allowed) throw new AppError("not_found");
  if (s.author_id === viewerId) throw new AppError("bad_request");
  return { ...s, canManage: allowed.canManage };
}

/** Inserts the view row when the viewer interacts before the view was recorded, counting it as a view */
const viewStmts = (ctx: Ctx, viewerId: string, storyId: string) => {
  const db = ctx.db.get("content");
  return [
    stmt(db, "INSERT OR IGNORE INTO story_views (story_id, viewer_id, created_at) VALUES (?, ?, ?)", storyId, viewerId, ctx.now),
    stmt(db, "UPDATE stories SET views = views + 1 WHERE id = ? AND changes() = 1", storyId),
  ];
};

/** Like or unlike; the like count only moves when the viewer's state changed. */
export async function like(ctx: Ctx, viewerId: string, storyId: string, on: boolean): Promise<void> {
  await target(ctx, viewerId, storyId);
  const db = ctx.db.get("content");
  await batch(db, [
    ...(on ? viewStmts(ctx, viewerId, storyId) : []),
    stmt(db, "UPDATE story_views SET liked = ? WHERE story_id = ? AND viewer_id = ? AND liked = ?", on ? 1 : 0, storyId, viewerId, on ? 0 : 1),
    stmt(db, "UPDATE stories SET likes = likes + ? WHERE id = ? AND changes() = 1", on ? 1 : -1, storyId),
  ]);
}

/** One vote per viewer, final. Returns the results, which the viewer may now see. */
export async function vote(ctx: Ctx, viewerId: string, storyId: string, option: number): Promise<NonNullable<StoryView["poll"]>> {
  const s = await target(ctx, viewerId, storyId);
  const options = s.poll_counts ? (JSON.parse(s.poll_counts) as number[]).length : 0;
  if (option < 0 || option >= options) throw new AppError("bad_request");
  const db = ctx.db.get("content");
  const path = `$[${option}]`;
  await batch(db, [
    ...viewStmts(ctx, viewerId, storyId),
    stmt(db, "INSERT OR IGNORE INTO story_poll_votes (story_id, voter_id, option, created_at) VALUES (?, ?, ?, ?)", storyId, viewerId, option, ctx.now),
    stmt(db, "UPDATE stories SET poll_counts = json_set(poll_counts, ?, json_extract(poll_counts, ?) + 1) WHERE id = ? AND changes() = 1", path, path, storyId),
  ]);
  const [after, mine] = await Promise.all([
    one<{ poll_counts: string }>(db, "SELECT poll_counts FROM stories WHERE id = ?", storyId),
    one<{ option: number }>(db, "SELECT option FROM story_poll_votes WHERE story_id = ? AND voter_id = ?", storyId, viewerId),
  ]);
  return { counts: JSON.parse(after!.poll_counts) as number[], voted: mine?.option ?? option };
}

/** What a DM reply quotes: the Story's author and a still image of it */
export async function replyTarget(ctx: Ctx, viewerId: string, storyId: string): Promise<{ authorId: string; preview: string; nsfw: boolean }> {
  const s = await target(ctx, viewerId, storyId);
  const m = mediaView(ctx, JSON.parse(s.media) as StoredMedia);
  return { authorId: s.author_id, preview: m.kind === "image" ? m.url : (m.poster ?? ""), nsfw: !!s.nsfw };
}

/** Called once the reply was delivered, for the owner's viewers list */
export async function markReplied(ctx: Ctx, viewerId: string, storyId: string): Promise<void> {
  const db = ctx.db.get("content");
  await batch(db, [...viewStmts(ctx, viewerId, storyId), stmt(db, "UPDATE story_views SET replied = 1 WHERE story_id = ? AND viewer_id = ?", storyId, viewerId)]);
}

/**
 * Answer the Q&A sticker, once per viewer and final; a repeated answer changes nothing. The author is notified of
 * each new answer.
 */
export async function answer(ctx: Ctx, viewerId: string, storyId: string, text: string): Promise<void> {
  const s = await target(ctx, viewerId, storyId);
  if (!(s.overlays && (JSON.parse(s.overlays) as StoryOverlay[]).some((o) => o.type === "question"))) throw new AppError("bad_request");
  const db = ctx.db.get("content");
  const [, , inserted] = await batch(db, [
    ...viewStmts(ctx, viewerId, storyId),
    stmt(db, "INSERT OR IGNORE INTO story_answers (story_id, responder_id, text, created_at) VALUES (?, ?, ?, ?)", storyId, viewerId, text, ctx.now),
    stmt(db, "UPDATE stories SET answers = answers + 1 WHERE id = ? AND changes() = 1", storyId),
  ]);
  if (inserted?.meta.changes) {
    await ctx.jobs.dispatchMany([
      { type: "notify", accountId: s.author_id, kind: "story_answer", actorId: viewerId, subjectId: storyId },
      { type: "moderation.scan", subject: "answer", id: `${storyId}:${viewerId}`, ai: await moderation.sampled(ctx, viewerId) },
    ]);
  }
}

/** Text of an answer still shown, for the AI check; key is "<storyId>:<responderId>" */
export async function answerText(ctx: Ctx, key: string): Promise<{ text: string; responderId: string } | null> {
  const [storyId, responderId] = key.split(":");
  if (!storyId || !responderId) return null;
  const a = await one<{ text: string }>(ctx.db.get("content"), "SELECT text FROM story_answers WHERE story_id = ? AND responder_id = ? AND removed_at IS NULL", storyId, responderId);
  return a && { text: a.text, responderId };
}

/**
 * Apply a moderation.scan verdict (blocking labels; empty = pass) to an answer: a blocked one is hidden from the
 * author's list and leaves the count. Answers are private to the author, so no report is filed. Returns whether it
 * was hidden now, so a redelivered job changes nothing.
 */
export async function applyAnswerScan(ctx: Ctx, key: string, labels: string[]): Promise<boolean> {
  const [storyId, responderId] = key.split(":");
  if (!labels.length || !storyId || !responderId) return false;
  const db = ctx.db.get("content");
  const [hidden] = await batch(db, [
    stmt(db, "UPDATE story_answers SET removed_at = ? WHERE story_id = ? AND responder_id = ? AND removed_at IS NULL", ctx.now, storyId, responderId),
    stmt(db, "UPDATE stories SET answers = MAX(answers - 1, 0) WHERE id = ? AND changes() = 1", storyId),
  ]);
  return !!hidden?.meta.changes;
}

/** Answers to a Story's Q&A sticker, most recent first, without those the AI check hid; managers of the author only. */
export async function answers(ctx: Ctx, actorId: string, storyId: string, cursor: string | undefined, limit: number): Promise<Page<StoryAnswerView>> {
  const db = ctx.db.get("content");
  const s = await one<{ author_id: string }>(db, "SELECT author_id FROM stories WHERE id = ?", storyId);
  if (!s) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, s.author_id))) throw new AppError("forbidden");
  const c = decodeCursor(cursor);
  const rows = await many<{ responder_id: string; text: string; created_at: number }>(
    db,
    `SELECT responder_id, text, created_at FROM story_answers INDEXED BY story_answers_recent
      WHERE story_id = ? AND removed_at IS NULL ${c ? "AND (created_at, responder_id) < (?, ?)" : ""}
      ORDER BY created_at DESC, responder_id DESC LIMIT ?`,
    storyId,
    ...(c ? [Number(c[0]), c[1], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const summaries = await accounts.summaries(ctx, page.map((r) => r.responder_id));
  return {
    items: page.flatMap((r) => {
      const account = summaries.get(r.responder_id);
      return account ? [{ account, text: r.text, answeredAt: new Date(r.created_at).toISOString() }] : [];
    }),
    next: rows.length > limit && last ? encodeCursor([last.created_at, last.responder_id]) : null,
  };
}

/**
 * Quick reaction: one emoji per viewer, a new one replaces it. It is kept on the view row for the owner's viewers
 * list rather than sent as a DM, so it never costs points, counts against the Character chat cap or asks a Character
 * for a reply. Only the viewer's first reaction to a Story notifies the author.
 */
export async function react(ctx: Ctx, viewerId: string, storyId: string, emoji: string): Promise<void> {
  const s = await target(ctx, viewerId, storyId);
  const db = ctx.db.get("content");
  const [, , first] = await batch(db, [
    ...viewStmts(ctx, viewerId, storyId),
    stmt(db, "UPDATE story_views SET reaction = ? WHERE story_id = ? AND viewer_id = ? AND reaction IS NULL", emoji, storyId, viewerId),
    stmt(db, "UPDATE story_views SET reaction = ? WHERE story_id = ? AND viewer_id = ?", emoji, storyId, viewerId),
  ]);
  if (first?.meta.changes) await ctx.jobs.dispatch({ type: "notify", accountId: s.author_id, kind: "story_reaction", actorId: viewerId, subjectId: storyId });
}

/**
 * Tip on a Story, paid to its author, who must be in the creator program. Managers cannot tip the accounts they
 * run. The idempotency key makes a retried request a no-op.
 */
export async function tip(ctx: Ctx, fromId: string, storyId: string, points: number, note: string | null, idemKey: string): Promise<string> {
  const s = await target(ctx, fromId, storyId);
  if (s.canManage) throw new AppError("bad_request");
  await creator.requireCreator(ctx, s.author_id);
  return commerce.tip(ctx, fromId, s.author_id, points, { type: "story", id: storyId }, note, idemKey);
}
