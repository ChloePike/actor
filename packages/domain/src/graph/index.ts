import { AppError, decodeCursor, encodeCursor } from "@app/core";
import { batch, many, one, run, stmt, type Db } from "@app/db";
import type { BlockedAccountView, FollowRequestView, FollowState, GrowthPeriod, Page } from "@app/contracts";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import { assertCanView } from "./visibility.ts";

export { assertCanView, excludedAuthors, relationship, visibility, type Relationship, type Visibility } from "./visibility.ts";

/** Bound on the "followers you know" count; the profile shows "+N" up to it */
const KNOWN_FOLLOWERS_CAP = 1000;

/**
 * "Followers you know": accounts the viewer follows that follow the target. Walks the viewer's own follow list with a
 * primary-key probe each, so the cost depends on how many the viewer follows, not on the target's audience.
 */
export async function knownFollowers(ctx: Ctx, viewerId: string, targetId: string, sample: number): Promise<{ ids: string[]; total: number }> {
  const db = ctx.db.get("core");
  const known = "FROM follows mine WHERE mine.follower_id = ?1 AND mine.followee_id <> ?2 AND EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = mine.followee_id AND f.followee_id = ?2)";
  const [ids, total] = await Promise.all([
    many<{ id: string }>(db, `SELECT mine.followee_id AS id ${known} LIMIT ?3`, viewerId, targetId, sample),
    one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM (SELECT 1 ${known} LIMIT ?3)`, viewerId, targetId, KNOWN_FOLLOWERS_CAP),
  ]);
  return { ids: ids.map((r) => r.id), total: total?.n ?? 0 };
}

const DAY = 86_400_000;
/** Windows of the "Rising" rankings, in UTC days including today; follow_days keeps the longest */
const GROWTH_PERIODS: Record<GrowthPeriod, number> = { day: 1, week: 7, month: 30 };
export const GROWTH_DAYS = GROWTH_PERIODS.month;

/**
 * Adds delta to today's follower change of ?3 (the rising rankings of Characters and people). ?1 = day, ?2 = delta;
 * `cond` may add more conditions on the same parameters.
 */
function followDay(db: Db, ctx: Ctx, accountId: string, delta: number, cond = "", ...more: unknown[]) {
  return stmt(
    db,
    `INSERT INTO follow_days (day, account_id, delta) SELECT ?1, id, ?2 FROM accounts WHERE id = ?3 ${cond}
     ON CONFLICT(day, account_id) DO UPDATE SET delta = delta + excluded.delta`,
    Math.floor(ctx.now / DAY),
    delta,
    accountId,
    ...more,
  );
}

/** Hourly: rebuilds account_growth (net new followers per period) and prunes day rows older than the longest one. */
export async function refreshGrowth(ctx: Ctx): Promise<void> {
  const db = ctx.db.get("core");
  const today = Math.floor(ctx.now / DAY);
  await batch(db, [
    stmt(db, "DELETE FROM follow_days WHERE day <= ?", today - GROWTH_DAYS),
    stmt(db, "DELETE FROM account_growth"),
    ...Object.entries(GROWTH_PERIODS).map(([period, days]) =>
      stmt(db, "INSERT INTO account_growth (period, account_id, growth) SELECT ?, account_id, SUM(delta) FROM follow_days WHERE day > ? GROUP BY account_id HAVING SUM(delta) > 0", period, today - days),
    ),
  ]);
}

/** Inserts the edge and bumps both counters; false when it already existed. */
async function addFollow(ctx: Ctx, followerId: string, followeeId: string): Promise<boolean> {
  const db = ctx.db.get("core");
  // INSERT OR IGNORE, and bump counters only when a row was actually inserted
  const [ins] = await batch(db, [stmt(db, "INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)", followerId, followeeId, ctx.now)]);
  if (!ins?.meta.changes) return false;
  await batch(db, [
    stmt(db, "UPDATE accounts SET following = following + 1 WHERE id = ?", followerId),
    stmt(db, "UPDATE accounts SET followers = followers + 1 WHERE id = ?", followeeId),
    followDay(db, ctx, followeeId, 1),
  ]);
  return true;
}

/**
 * Follow, or request to follow a private account. Whoever manages the private account (owner, agency member)
 * follows it directly. A pending request is announced to the account with a follow_request notification.
 */
export async function follow(ctx: Ctx, followerId: string, followeeId: string): Promise<FollowState> {
  if (followerId === followeeId) throw new AppError("bad_request");
  const db = ctx.db.get("core");
  const target = await one<{ is_private: number; blocked: number; following: number; manages: number }>(
    db,
    `SELECT a.is_private,
       EXISTS (SELECT 1 FROM blocks b WHERE b.account_id = a.id AND b.target_id = ?1 AND b.kind = 'block') AS blocked,
       EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ?1 AND f.followee_id = a.id) AS following,
       (a.owner_id = ?1 OR EXISTS (SELECT 1 FROM agency_members m WHERE m.agency_id = a.owner_id AND m.member_id = ?1)) AS manages
     FROM accounts a WHERE a.id = ?2 AND a.status = 'active'`,
    followerId,
    followeeId,
  );
  if (!target) throw new AppError("not_found");
  if (target.blocked) throw new AppError("forbidden");
  if (target.following) return "following";
  if (target.is_private && !target.manages) {
    const [ins] = await batch(db, [stmt(db, "INSERT OR IGNORE INTO follow_requests (requester_id, target_id, created_at) VALUES (?, ?, ?)", followerId, followeeId, ctx.now)]);
    if (ins?.meta.changes) await ctx.jobs.dispatch({ type: "notify", accountId: followeeId, kind: "follow_request", actorId: followerId, subjectId: followeeId });
    return "requested";
  }
  if (await addFollow(ctx, followerId, followeeId)) {
    await ctx.jobs.dispatchMany([
      { type: "notify", accountId: followeeId, kind: "follow", actorId: followerId, subjectId: followerId },
      { type: "recommend.signal", accountId: followerId, signal: "follow", subject: "account", id: followeeId },
    ]);
  }
  return "following";
}

/** Unfollow; also withdraws a pending request. */
export async function unfollow(ctx: Ctx, followerId: string, followeeId: string): Promise<void> {
  const db = ctx.db.get("core");
  const [del] = await batch(db, [
    stmt(db, "DELETE FROM follows WHERE follower_id = ? AND followee_id = ?", followerId, followeeId),
    stmt(db, "DELETE FROM follow_requests WHERE requester_id = ? AND target_id = ?", followerId, followeeId),
  ]);
  if (!del?.meta.changes) return;
  await batch(db, [
    stmt(db, "UPDATE accounts SET following = MAX(following - 1, 0) WHERE id = ?", followerId),
    stmt(db, "UPDATE accounts SET followers = MAX(followers - 1, 0) WHERE id = ?", followeeId),
    followDay(db, ctx, followeeId, -1),
  ]);
}

async function requireManager(ctx: Ctx, actorId: string, accountId: string): Promise<void> {
  if (!(await accounts.canManage(ctx, actorId, accountId))) throw new AppError("forbidden");
}

/** Pending requests to a private account, newest first. Cursor = (created_at, requester_id) */
export async function followRequests(ctx: Ctx, actorId: string, accountId: string, cursor: string | undefined, limit: number): Promise<Page<FollowRequestView>> {
  await requireManager(ctx, actorId, accountId);
  const c = decodeCursor(cursor);
  const rows = await many<{ requester_id: string; created_at: number }>(
    ctx.db.get("core"),
    `SELECT requester_id, created_at FROM follow_requests INDEXED BY follow_requests_target
      WHERE target_id = ? ${c ? "AND (created_at, requester_id) < (?, ?)" : ""}
      ORDER BY created_at DESC, requester_id DESC LIMIT ?`,
    ...(c ? [accountId, Number(c[0]), c[1], limit + 1] : [accountId, limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const s = await accounts.summaries(ctx, page.map((r) => r.requester_id));
  return {
    items: page.flatMap((r) => {
      const account = s.get(r.requester_id);
      return account ? [{ account, createdAt: new Date(r.created_at).toISOString() }] : [];
    }),
    next: rows.length > limit && last ? encodeCursor([last.created_at, last.requester_id]) : null,
  };
}

/** Approve or decline one request. Approval turns it into a follow and tells the requester. */
export async function answerFollowRequest(ctx: Ctx, actorId: string, accountId: string, requesterId: string, approve: boolean): Promise<void> {
  await requireManager(ctx, actorId, accountId);
  const db = ctx.db.get("core");
  const [del] = await batch(db, [stmt(db, "DELETE FROM follow_requests WHERE requester_id = ? AND target_id = ?", requesterId, accountId)]);
  if (!del?.meta.changes) throw new AppError("not_found");
  if (approve && (await addFollow(ctx, requesterId, accountId))) {
    await ctx.jobs.dispatchMany([
      { type: "notify", accountId: requesterId, kind: "follow_accepted", actorId: accountId, subjectId: accountId },
      { type: "recommend.signal", accountId: requesterId, signal: "follow", subject: "account", id: accountId },
    ]);
  }
}

/** An account that turns public accepts every pending request at once (set-based, one transaction). */
export async function acceptAllFollowRequests(ctx: Ctx, accountId: string): Promise<void> {
  const db = ctx.db.get("core");
  const fresh = "FROM follow_requests r WHERE r.target_id = ? AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = r.requester_id AND f.followee_id = r.target_id)";
  await batch(db, [
    stmt(db, `UPDATE accounts SET following = following + 1 WHERE id IN (SELECT r.requester_id ${fresh})`, accountId),
    stmt(db, `UPDATE accounts SET followers = followers + (SELECT COUNT(*) ${fresh}) WHERE id = ?`, accountId, accountId),
    stmt(
      db,
      `INSERT INTO follow_days (day, account_id, delta)
       SELECT ?, a.id, n.c FROM accounts a, (SELECT COUNT(*) AS c ${fresh}) n WHERE a.id = ? AND n.c > 0
       ON CONFLICT(day, account_id) DO UPDATE SET delta = delta + excluded.delta`,
      Math.floor(ctx.now / DAY),
      accountId,
      accountId,
    ),
    stmt(db, "INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) SELECT requester_id, target_id, ? FROM follow_requests WHERE target_id = ?", ctx.now, accountId),
    stmt(db, "DELETE FROM follow_requests WHERE target_id = ?", accountId),
  ]);
}

/**
 * Block or mute. A block also removes follows and pending requests in both directions; a mute only hides the
 * account from the muter's feeds. Muting an already blocked account keeps the block.
 */
export async function block(ctx: Ctx, accountId: string, targetId: string, kind: "block" | "mute"): Promise<void> {
  if (accountId === targetId) throw new AppError("bad_request");
  const db = ctx.db.get("core");
  if (!(await one(db, "SELECT 1 FROM accounts WHERE id = ?", targetId))) throw new AppError("not_found");
  if (kind === "mute") {
    await run(db, "INSERT OR IGNORE INTO blocks (account_id, target_id, kind, created_at) VALUES (?, ?, 'mute', ?)", accountId, targetId, ctx.now);
    return;
  }
  await batch(db, [
    stmt(
      db,
      "INSERT INTO blocks (account_id, target_id, kind, created_at) VALUES (?, ?, 'block', ?) ON CONFLICT(account_id, target_id) DO UPDATE SET kind = 'block', created_at = excluded.created_at WHERE blocks.kind <> 'block'",
      accountId,
      targetId,
      ctx.now,
    ),
    stmt(db, "DELETE FROM follow_requests WHERE (requester_id = ?1 AND target_id = ?2) OR (requester_id = ?2 AND target_id = ?1)", accountId, targetId),
    // Counters first, while the edges they depend on still exist.
    ...[
      [accountId, targetId],
      [targetId, accountId],
    ].flatMap(([a, b]) => [
      stmt(db, "UPDATE accounts SET following = MAX(following - 1, 0) WHERE id = ?1 AND EXISTS (SELECT 1 FROM follows WHERE follower_id = ?1 AND followee_id = ?2)", a, b),
      stmt(db, "UPDATE accounts SET followers = MAX(followers - 1, 0) WHERE id = ?2 AND EXISTS (SELECT 1 FROM follows WHERE follower_id = ?1 AND followee_id = ?2)", a, b),
      followDay(db, ctx, b!, -1, "AND EXISTS (SELECT 1 FROM follows WHERE follower_id = ?4 AND followee_id = ?3)", a),
    ]),
    stmt(db, "DELETE FROM follows WHERE (follower_id = ?1 AND followee_id = ?2) OR (follower_id = ?2 AND followee_id = ?1)", accountId, targetId),
  ]);
}

export async function unblock(ctx: Ctx, accountId: string, targetId: string, kind: "block" | "mute"): Promise<void> {
  await run(ctx.db.get("core"), "DELETE FROM blocks WHERE account_id = ? AND target_id = ? AND kind = ?", accountId, targetId, kind);
}

/** Settings list of blocked or muted accounts, newest first. Cursor = (created_at, target_id) */
export async function blocked(ctx: Ctx, accountId: string, kind: "block" | "mute", cursor: string | undefined, limit: number): Promise<Page<BlockedAccountView>> {
  const c = decodeCursor(cursor);
  const rows = await many<{ target_id: string; created_at: number }>(
    ctx.db.get("core"),
    `SELECT target_id, created_at FROM blocks INDEXED BY blocks_account_time
      WHERE account_id = ? AND kind = ? ${c ? "AND (created_at, target_id) < (?, ?)" : ""}
      ORDER BY created_at DESC, target_id DESC LIMIT ?`,
    ...(c ? [accountId, kind, Number(c[0]), c[1], limit + 1] : [accountId, kind, limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const s = await accounts.summaries(ctx, page.map((r) => r.target_id));
  return {
    items: page.flatMap((r) => {
      const account = s.get(r.target_id);
      return account ? [{ account, kind, createdAt: new Date(r.created_at).toISOString() }] : [];
    }),
    next: rows.length > limit && last ? encodeCursor([last.created_at, last.target_id]) : null,
  };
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

/** The follower's state toward each account (follow-back buttons on notifications) */
export async function followStates(ctx: Ctx, followerId: string, ids: string[]): Promise<Map<string, FollowState>> {
  if (!ids.length) return new Map();
  const rows = await many<{ id: string; state: FollowState }>(
    ctx.db.get("core"),
    `SELECT value AS id, CASE WHEN EXISTS (SELECT 1 FROM follows WHERE follower_id = ?1 AND followee_id = value) THEN 'following'
       WHEN EXISTS (SELECT 1 FROM follow_requests WHERE requester_id = ?1 AND target_id = value) THEN 'requested' ELSE 'none' END AS state
       FROM json_each(?2)`,
    followerId,
    JSON.stringify(ids),
  );
  return new Map(rows.map((r) => [r.id, r.state]));
}

export type FollowDir = "followers" | "following" | "mutual" | "known";

/**
 * A page of an account's followers or followings, (`mutual`) the accounts it follows that follow it back, or (`known`)
 * the accounts the viewer follows that follow it.
 * `q` keeps those whose username or display name contains it, checked per row by primary key.
 */
export async function list(ctx: Ctx, accountId: string, dir: FollowDir, cursor: string | undefined, limit: number, q?: string): Promise<Page<string>> {
  await assertCanView(ctx, accountId);
  const viewer = ctx.viewer?.id;
  if (dir === "known" && !viewer) return { items: [], next: null };
  const c = decodeCursor(cursor);
  const [col, other, idx] = dir === "followers" ? ["followee_id", "follower_id", "follows_followee"] : ["follower_id", "followee_id", "follows_follower_time"];
  const where = [`${col} = ?`];
  const args: unknown[] = [dir === "known" ? viewer : accountId];
  if (dir === "known") {
    where.push(`${other} <> ?`, `EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = follows.${other} AND f.followee_id = ?)`);
    args.push(accountId, accountId);
  } else if (dir === "mutual") {
    where.push(`EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = follows.${other} AND f.followee_id = ?)`);
    args.push(accountId);
  }
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
    where.push(`EXISTS (SELECT 1 FROM accounts a WHERE a.id = follows.${other} AND (a.username LIKE ? ESCAPE '\\' OR a.display_name LIKE ? ESCAPE '\\'))`);
    args.push(like, like);
  }
  if (c) {
    where.push(`(created_at, ${other}) < (?, ?)`);
    args.push(Number(c[0]), c[1]);
  }
  const rows = await many<{ id: string; created_at: number }>(
    ctx.db.get("core"),
    `SELECT ${other} AS id, created_at FROM follows INDEXED BY ${idx} WHERE ${where.join(" AND ")} ORDER BY created_at DESC, ${other} DESC LIMIT ?`,
    ...args,
    limit + 1,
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

// ---------- Post notifications (profile bell) ----------

/** Turn "notify me when this account posts" on or off; only for accounts the subscriber may see, never one's own */
export async function subscribe(ctx: Ctx, subscriberId: string, accountId: string, on: boolean): Promise<void> {
  const db = ctx.db.get("core");
  if (!on) {
    await run(db, "DELETE FROM post_subscriptions WHERE account_id = ? AND subscriber_id = ?", accountId, subscriberId);
    return;
  }
  if (subscriberId === accountId) throw new AppError("bad_request");
  const rel = await assertCanView(ctx, accountId);
  if (rel.blocking) throw new AppError("forbidden");
  await run(db, "INSERT OR IGNORE INTO post_subscriptions (account_id, subscriber_id, created_at) VALUES (?, ?, ?)", accountId, subscriberId, ctx.now);
}

export async function subscribed(ctx: Ctx, subscriberId: string, accountId: string): Promise<boolean> {
  return !!(await one(ctx.db.get("core"), "SELECT 1 FROM post_subscriptions WHERE account_id = ? AND subscriber_id = ?", accountId, subscriberId));
}

/**
 * A page of the subscribers to notify about a new post: the author has not blocked them, and when only followers may
 * see the post (followers-only post or private author) they follow the author. The notify job drops recipients who
 * blocked or muted the author.
 */
export async function subscribersPage(ctx: Ctx, accountId: string, followersOnly: boolean, after: string | null, limit: number): Promise<string[]> {
  const rows = await many<{ id: string }>(
    ctx.db.get("core"),
    `SELECT s.subscriber_id AS id FROM post_subscriptions s
      WHERE s.account_id = ?1 AND s.subscriber_id > ?2
        AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.account_id = ?1 AND b.target_id = s.subscriber_id AND b.kind = 'block')
        AND (?3 = 0 OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = s.subscriber_id AND f.followee_id = ?1))
      ORDER BY s.subscriber_id LIMIT ?4`,
    accountId,
    after ?? "",
    followersOnly ? 1 : 0,
    limit,
  );
  return rows.map((r) => r.id);
}
