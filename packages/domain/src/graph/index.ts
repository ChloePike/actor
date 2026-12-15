import { AppError, decodeCursor, encodeCursor } from "@app/core";
import { batch, many, one, stmt } from "@app/db";
import type { Page } from "@app/contracts";
import type { Ctx } from "../context.ts";

export async function follow(ctx: Ctx, followerId: string, followeeId: string): Promise<void> {
  if (followerId === followeeId) throw new AppError("bad_request");
  const db = ctx.db.get("core");
  const blocked = await one(db, "SELECT 1 FROM blocks WHERE account_id = ? AND target_id = ? AND kind = 'block'", followeeId, followerId);
  if (blocked) throw new AppError("forbidden");
  // INSERT OR IGNORE, and bump counters only when a row was actually inserted
  const [ins] = await batch(db, [stmt(db, "INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)", followerId, followeeId, ctx.now)]);
  if (!ins?.meta.changes) return;
  await batch(db, [
    stmt(db, "UPDATE accounts SET following = following + 1 WHERE id = ?", followerId),
    stmt(db, "UPDATE accounts SET followers = followers + 1 WHERE id = ?", followeeId),
  ]);
  await ctx.jobs.dispatch({ type: "notify", accountId: followeeId, kind: "follow", actorId: followerId, subjectId: followerId });
}

export async function unfollow(ctx: Ctx, followerId: string, followeeId: string): Promise<void> {
  const db = ctx.db.get("core");
  const [del] = await batch(db, [stmt(db, "DELETE FROM follows WHERE follower_id = ? AND followee_id = ?", followerId, followeeId)]);
  if (!del?.meta.changes) return;
  await batch(db, [
    stmt(db, "UPDATE accounts SET following = MAX(following - 1, 0) WHERE id = ?", followerId),
    stmt(db, "UPDATE accounts SET followers = MAX(followers - 1, 0) WHERE id = ?", followeeId),
  ]);
}

export async function isFollowing(ctx: Ctx, followerId: string, followeeIds: string[]): Promise<Set<string>> {
  if (!followeeIds.length) return new Set();
  const rows = await many<{ followee_id: string }>(
    ctx.db.get("core"),
    `SELECT followee_id FROM follows WHERE follower_id = ? AND followee_id IN (${followeeIds.map(() => "?").join(",")})`,
    followerId,
    ...followeeIds,
  );
  return new Set(rows.map((r) => r.followee_id));
}

/** Followers / following list; cursor = (created_at, id) */
export async function list(ctx: Ctx, accountId: string, dir: "followers" | "following", cursor: string | undefined, limit: number): Promise<Page<string>> {
  const c = decodeCursor(cursor);
  const db = ctx.db.get("core");
  const [col, other, idx] = dir === "followers" ? ["followee_id", "follower_id", "follows_followee"] : ["follower_id", "followee_id", "follows_follower_time"];
  const rows = await many<{ id: string; created_at: number }>(
    db,
    `SELECT ${other} AS id, created_at FROM follows INDEXED BY ${idx}
      WHERE ${col} = ? ${c ? "AND (created_at, " + other + ") < (?, ?)" : ""}
      ORDER BY created_at DESC, ${other} DESC LIMIT ?`,
    ...(c ? [accountId, Number(c[0]), c[1], limit + 1] : [accountId, limit + 1]),
  );
  const more = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return { items: items.map((r) => r.id), next: more && last ? encodeCursor([last.created_at, last.id]) : null };
}

/** Follower IDs page for timeline fan-out (processed in batches by jobs) */
export async function followerIdsPage(db: D1Database | D1DatabaseSession, accountId: string, after: string | null, limit: number): Promise<string[]> {
  const rows = await many<{ follower_id: string }>(
    db,
    `SELECT follower_id FROM follows WHERE followee_id = ? ${after ? "AND follower_id > ?" : ""} ORDER BY follower_id LIMIT ?`,
    ...(after ? [accountId, after, limit] : [accountId, limit]),
  );
  return rows.map((r) => r.follower_id);
}
