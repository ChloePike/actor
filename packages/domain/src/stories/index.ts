import type { StoryRingView } from "@app/contracts";
import { AppError, newId } from "@app/core";
import { many, one, placeholders, run } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { TierEntitlements } from "../config/index.ts";
import type { Ctx } from "../context.ts";

const DAY = 24 * 3600_000;

/** Post a story, limited per day by subscription tier (free tier: 1). */
export async function create(ctx: Ctx, actorId: string, input: { authorId: string; media: { key: string; kind: "image" | "video"; width: number; height: number }; nsfw: boolean }): Promise<string> {
  if (!(await accounts.canManage(ctx, actorId, input.authorId))) throw new AppError("forbidden");
  const db = ctx.db.get("content");
  const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
  const tier = ctx.viewer?.tier ?? 0;
  const limit = tiers[String(tier)]?.storiesPerDay ?? 1;
  const used = await one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM stories WHERE author_id = ? AND created_at > ?", input.authorId, ctx.now - DAY);
  if ((used?.n ?? 0) >= limit) throw new AppError("payment_required", "daily story limit reached");
  const ttl = await ctx.config.get<number>("story.ttl_hours", 24);
  const id = newId(ctx.now);
  await run(
    db,
    "INSERT INTO stories (id, author_id, posted_by, media, nsfw, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    input.authorId,
    actorId === input.authorId ? null : actorId,
    JSON.stringify(input.media),
    input.nsfw ? 1 : 0,
    ctx.now + ttl * 3600_000,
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
      WHERE s.author_id IN (${placeholders(ids.length)}) AND s.expires_at > ?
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

export async function markSeen(ctx: Ctx, viewerId: string, storyId: string): Promise<void> {
  await run(ctx.db.get("content"), "INSERT OR IGNORE INTO story_views (story_id, viewer_id, created_at) VALUES (?, ?, ?)", storyId, viewerId, ctx.now);
}
