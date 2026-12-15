import type { MediaView, StoryQuotaView, StoryReelView, StoryRingView, StoryView } from "@app/contracts";
import { AppError, newId } from "@app/core";
import { batch, many, one, placeholders, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { TierEntitlements } from "../config/index.ts";
import type { Ctx } from "../context.ts";

const DAY = 24 * 3600_000;

interface StoredMedia {
  key: string;
  kind: "image" | "video";
  width: number;
  height: number;
  durationMs?: number;
  /** Set by the transcode job */
  hls?: string;
  poster?: string | null;
}

/** Daily cap from the poster's tier; the window is the last 24 hours, not the calendar day. */
export async function quota(ctx: Ctx, authorId: string): Promise<StoryQuotaView> {
  const [tiers, ttlHours, used] = await Promise.all([
    ctx.config.get<Record<string, TierEntitlements>>("tiers", {}),
    ctx.config.get<number>("story.ttl_hours", 24),
    one<{ n: number }>(ctx.db.get("content"), "SELECT COUNT(*) AS n FROM stories WHERE author_id = ? AND created_at > ?", authorId, ctx.now - DAY),
  ]);
  return { limit: tiers[String(ctx.viewer?.tier ?? 0)]?.storiesPerDay ?? 1, used: used?.n ?? 0, ttlHours };
}

/** Post a story, limited per day by subscription tier (free tier: 1). */
export async function create(ctx: Ctx, actorId: string, input: { authorId: string; media: Omit<StoredMedia, "hls" | "poster">; nsfw: boolean }): Promise<string> {
  if (!(await accounts.canManage(ctx, actorId, input.authorId))) throw new AppError("forbidden");
  // Upload keys are namespaced by uploader (see media.requestUpload); only your own uploads can be posted.
  if (!input.media.key.startsWith(`u/${actorId}/`)) throw new AppError("forbidden");
  const q = await quota(ctx, input.authorId);
  if (q.used >= q.limit) throw new AppError("story_limit", "daily story limit reached", { limit: q.limit });
  const id = newId(ctx.now);
  const { key, kind, width, height, durationMs } = input.media;
  await run(
    ctx.db.get("content"),
    "INSERT INTO stories (id, author_id, posted_by, media, nsfw, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    input.authorId,
    actorId === input.authorId ? null : actorId,
    JSON.stringify({ key, kind, width, height, durationMs }),
    input.nsfw ? 1 : 0,
    ctx.now + q.ttlHours * 3600_000,
    ctx.now,
  );
  return id;
}

/** Story bar: followed accounts with live stories, unseen first */
export async function rings(ctx: Ctx, followeeIds: string[]): Promise<StoryRingView[]> {
  if (!followeeIds.length) return [];
  const ids = followeeIds.slice(0, 100);
  const db = ctx.db.get("content");
  const viewer = ctx.viewer?.id ?? "";
  const rows = await many<{ author_id: string; total: number; seen: number }>(
    db,
    `SELECT s.author_id, COUNT(*) AS total, COUNT(v.viewer_id) AS seen
       FROM stories s LEFT JOIN story_views v ON v.story_id = s.id AND v.viewer_id = ?
      WHERE s.author_id IN (${placeholders(ids.length)}) AND s.expires_at > ? AND s.removed_at IS NULL
      GROUP BY s.author_id`,
    viewer,
    ...ids,
    ctx.now,
  );
  const summaries = await accounts.summaries(ctx, rows.map((r) => r.author_id));
  return rows
    .map((r) => ({ account: summaries.get(r.author_id)!, total: r.total, unseen: r.total - r.seen }))
    .filter((r) => r.account)
    .sort((a, b) => Number(b.unseen > 0) - Number(a.unseen > 0));
}

/** One account's live stories for the viewer, oldest first, with per-story seen state. */
export async function reel(ctx: Ctx, username: string): Promise<StoryReelView> {
  const author = await accounts.byUsername(ctx, username);
  if (!author) throw new AppError("not_found");
  const viewer = ctx.viewer?.id ?? "";
  const canManage = viewer ? await accounts.canManage(ctx, viewer, author.id) : false;
  if (!canManage) {
    // Blocked viewers see nothing; private accounts show stories to followers only.
    const [blocked, follows] = await Promise.all([
      one(ctx.db.get("core"), "SELECT 1 FROM blocks WHERE account_id = ? AND target_id = ? AND kind = 'block'", author.id, viewer),
      author.is_private ? one(ctx.db.get("core"), "SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?", viewer, author.id) : Promise.resolve(true),
    ]);
    if (blocked || !follows) throw new AppError("not_found");
  }
  const [summaries, rows] = await Promise.all([
    accounts.summaries(ctx, [author.id]),
    many<{ id: string; media: string; nsfw: number; views: number; created_at: number; seen: number }>(
      ctx.db.get("content"),
      `SELECT s.id, s.media, s.nsfw, s.views, s.created_at, v.viewer_id IS NOT NULL AS seen
         FROM stories s LEFT JOIN story_views v ON v.story_id = s.id AND v.viewer_id = ?
        WHERE s.author_id = ? AND s.expires_at > ? AND s.removed_at IS NULL
        ORDER BY s.id LIMIT 100`,
      viewer,
      author.id,
      ctx.now,
    ),
  ]);
  const account = summaries.get(author.id);
  if (!account) throw new AppError("not_found");
  const items = rows.map((r): StoryView => ({
    id: r.id,
    media: mediaView(ctx, JSON.parse(r.media) as StoredMedia),
    nsfw: !!r.nsfw,
    createdAt: new Date(r.created_at).toISOString(),
    seen: !!r.seen,
    views: canManage ? r.views : null,
  }));
  return { account, items, canManage };
}

function mediaView(ctx: Ctx, m: StoredMedia): MediaView {
  return {
    url: ctx.media.publicUrl(m.key),
    kind: m.kind,
    width: m.width,
    height: m.height,
    hls: m.hls ? ctx.media.publicUrl(m.hls) : undefined,
    poster: m.poster ? ctx.media.publicUrl(m.poster) : undefined,
  };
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

export async function remove(ctx: Ctx, actorId: string, storyId: string): Promise<void> {
  const db = ctx.db.get("content");
  const s = await one<{ author_id: string }>(db, "SELECT author_id FROM stories WHERE id = ?", storyId);
  if (!s) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, s.author_id))) throw new AppError("forbidden");
  await batch(db, [stmt(db, "DELETE FROM story_views WHERE story_id = ?", storyId), stmt(db, "DELETE FROM stories WHERE id = ?", storyId)]);
}
