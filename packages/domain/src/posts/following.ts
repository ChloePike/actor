import type { Page, PostView } from "@app/contracts";
import { batch, many, stmt } from "@app/db";
import type { Ctx } from "../context.ts";
import { collect, type Candidate } from "./index.ts";

/**
 * Posts by accounts with at least this many followers are not fanned out on write; followers read them on demand.
 * Fan-in starts at half the threshold so an account that drops back below it keeps showing its posts made while large.
 */
export async function fanInThreshold(ctx: Ctx): Promise<number> {
  return ctx.config.get("feed.fan_in_followers", 10_000);
}

/** One D1 batch per page reads at most this many large accounts, newest follows first. */
const MAX_FAN_IN = 50;

interface TimelineEntry {
  postId: string;
  createdAt: number;
}

/**
 * "Following": the UserHub timeline (fan-out on write) merged with the latest posts of followed large accounts.
 * Both sources are ordered by (created_at, id) and paged with the same cursor; duplicates (posts fanned out before the
 * author crossed the threshold) are dropped.
 */
export async function following(
  ctx: Ctx,
  viewerId: string,
  timeline: (before: TimelineEntry | null, n: number) => Promise<TimelineEntry[]>,
  cursor: string | undefined,
  limit: number,
): Promise<Page<PostView>> {
  const threshold = Math.ceil((await fanInThreshold(ctx)) / 2);
  const large = (
    await many<{ followee_id: string }>(
      ctx.db.get("core"),
      `SELECT f.followee_id FROM follows f JOIN accounts a ON a.id = f.followee_id
        WHERE f.follower_id = ? AND a.followers >= ? AND a.status = 'active'
        ORDER BY f.created_at DESC LIMIT ${MAX_FAN_IN}`,
      viewerId,
      threshold,
    )
  ).map((r) => r.followee_id);

  const read = async (after: string[] | null, n: number): Promise<Candidate[]> => {
    const before = after ? { createdAt: Number(after[0]), postId: after[1] ?? "" } : null;
    const [hub, fanIn] = await Promise.all([timeline(before, n), fanInPage(ctx, large, before, n)]);
    const seen = new Set<string>();
    return [...hub, ...fanIn]
      .sort((a, b) => b.createdAt - a.createdAt || (a.postId < b.postId ? 1 : a.postId > b.postId ? -1 : 0))
      .filter((e) => !seen.has(e.postId) && seen.add(e.postId))
      .slice(0, n)
      .map((e) => ({ id: e.postId, key: [e.createdAt, e.postId] }));
  };
  return collect(ctx, read, cursor, limit);
}

/** Newest posts of each large account before the cursor: one indexed statement per author in a single batch. */
async function fanInPage(ctx: Ctx, authorIds: string[], before: TimelineEntry | null, n: number): Promise<TimelineEntry[]> {
  if (!authorIds.length) return [];
  const db = ctx.db.get("content");
  const results = await batch(
    db,
    authorIds.map((id) =>
      before
        ? stmt(
            db,
            `SELECT id, created_at FROM posts INDEXED BY posts_author_time
              WHERE author_id = ? AND status = 'published' AND kind <> 'reply' AND visibility <> 'private' AND (created_at, id) < (?, ?)
              ORDER BY created_at DESC, id DESC LIMIT ?`,
            id,
            before.createdAt,
            before.postId,
            n,
          )
        : stmt(
            db,
            `SELECT id, created_at FROM posts INDEXED BY posts_author_time
              WHERE author_id = ? AND status = 'published' AND kind <> 'reply' AND visibility <> 'private'
              ORDER BY created_at DESC, id DESC LIMIT ?`,
            id,
            n,
          ),
    ),
  );
  return results.flatMap((r) => (r.results as { id: string; created_at: number }[]).map((p) => ({ postId: p.id, createdAt: p.created_at })));
}
