/**
 * Boost: points buy promoted impressions of a post (boost.points_per_1000), shown in labeled promoted slots of the
 * "For you" feed (recommend.buildList) until they are served or the run ends. Impressions are counted by CounterShard
 * (boostCounterKey) into boosts.served and boost_daily. A boost ends when its impressions are served or its time is up
 * (settle, every minute) or when the buyer cancels; points for impressions not served go back to the buyer.
 */
import type { AdminBoostRow, BoostGoal, BoostSettings, BoostStats, BoostStatus, BoostSummary, BoostView, Page } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, many, one, placeholders, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import * as commerce from "../commerce/index.ts";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as posts from "../posts/index.ts";

const DAY = 86_400_000;

export async function settings(ctx: Ctx): Promise<BoostSettings & { allowNsfw: boolean }> {
  const get = <K extends "boost.points_per_1000" | "boost.min_points" | "boost.max_points" | "boost.max_days" | "boost.allow_nsfw">(k: K) =>
    ctx.config.get(k, CONFIG_DEFAULTS[k]) as Promise<(typeof CONFIG_DEFAULTS)[K]>;
  const [pointsPer1000, minPoints, maxPoints, maxDays, allowNsfw] = await Promise.all([
    get("boost.points_per_1000"),
    get("boost.min_points"),
    get("boost.max_points"),
    get("boost.max_days"),
    get("boost.allow_nsfw"),
  ]);
  return { pointsPer1000, minPoints, maxPoints, maxDays, allowNsfw };
}

/** Impressions a budget buys */
export function impressionsFor(points: number, pointsPer1000: number): number {
  return Math.floor((points * 1000) / Math.max(1, pointsPer1000));
}

/** Budget pro rata to the impressions served, rounded up, never above the budget */
export function spentFor(b: { budget: number; impressions: number; served: number }): number {
  return Math.min(b.budget, Math.ceil((b.budget * Math.min(b.served, b.impressions)) / b.impressions));
}

interface Row {
  id: string;
  account_id: string;
  post_id: string;
  budget: number;
  impressions: number;
  served: number;
  status: BoostStatus;
  goal: BoostGoal;
  spent: number | null;
  start_followers: number;
  start_likes: number;
  start_replies: number;
  start_reposts: number;
  start_views: number;
  chats: number;
  ends_at: number;
  ended_at: number | null;
  created_at: number;
}

const COLS = "id, account_id, post_id, budget, impressions, served, status, goal, spent, start_followers, start_likes, start_replies, start_reposts, start_views, chats, ends_at, ended_at, created_at";

function summary(r: Row): BoostSummary {
  return {
    id: r.id,
    postId: r.post_id,
    budget: r.budget,
    impressions: r.impressions,
    served: r.served,
    spent: r.spent ?? spentFor(r),
    status: r.status,
    goal: r.goal,
    endsAt: r.ends_at,
    endedAt: r.ended_at,
    createdAt: r.created_at,
  };
}

/**
 * Starts a boost on a post the buyer may act for (their own, or a Character they configure). The post must be public,
 * published and past the AI check; NSFW posts only when boost.allow_nsfw. One running boost per post.
 * A retried request (same idemKey) returns the boost the first attempt created.
 */
export async function create(ctx: Ctx, buyerId: string, input: { postId: string; points: number; days: number; goal?: BoostGoal }, idemKey: string): Promise<BoostView> {
  if ((await ctx.config.get<{ boost?: boolean }>("features", {})).boost === false) throw new AppError("forbidden", "boost off");
  const s = await settings(ctx);
  if (input.points < s.minPoints || input.points > s.maxPoints || input.days > s.maxDays) throw new AppError("bad_request");
  const db = ctx.db.primary("commerce");
  const idem = `boost:${buyerId}:${idemKey}`;
  const prev = await one<{ ref_id: string }>(db, "SELECT ref_id FROM points_ledger WHERE idem_key = ?", idem);
  if (prev) return view(ctx, buyerId, prev.ref_id);

  const p = await one<{ author_id: string; kind: string; nsfw: number; status: string; author_private: number; visibility: string; ai_status: string | null; likes: number; replies: number; reposts: number; views: number }>(
    ctx.db.primary("content"),
    "SELECT author_id, kind, nsfw, status, author_private, visibility, ai_status, likes, replies, reposts, views FROM posts WHERE id = ?",
    input.postId,
  );
  if (!p || p.status !== "published") throw new AppError("not_found");
  if (!(await accounts.canConfigure(ctx, buyerId, p.author_id))) throw new AppError("forbidden");
  if (p.kind === "reply" || p.kind === "repost" || p.author_private || p.visibility !== "public" || p.ai_status || (p.nsfw && !s.allowNsfw)) throw new AppError("boost_not_eligible");
  if (await one(db, "SELECT 1 FROM boosts INDEXED BY boosts_post WHERE post_id = ? AND status = 'active'", input.postId)) throw new AppError("conflict");
  const author = await one<{ followers: number }>(ctx.db.get("core"), "SELECT followers FROM accounts WHERE id = ?", p.author_id);

  const id = newId(ctx.now);
  const endsAt = ctx.now + input.days * DAY;
  await commerce.spend(ctx, buyerId, input.points, "boost", { type: "boost", id }, idem, (cdb, ledgerId) => [
    stmt(
      cdb,
      `INSERT INTO boosts (id, account_id, post_id, author_id, goal, budget, impressions, status, start_followers, start_likes, start_replies, start_reposts, start_views, ends_at, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM points_ledger WHERE id = ?)`,
      id, buyerId, input.postId, p.author_id, input.goal ?? "views", input.points, impressionsFor(input.points, s.pointsPer1000), author?.followers ?? 0, p.likes, p.replies, p.reposts, p.views, endsAt, ctx.now, ledgerId,
    ),
  ]);
  await posts.setBoostUntil(ctx, input.postId, endsAt);
  return view(ctx, buyerId, id);
}

async function row(ctx: Ctx, id: string): Promise<Row | null> {
  return one<Row>(ctx.db.primary("commerce"), `SELECT ${COLS} FROM boosts WHERE id = ?`, id);
}

export async function view(ctx: Ctx, buyerId: string, id: string): Promise<BoostView> {
  const r = await row(ctx, id);
  if (!r || r.account_id !== buyerId) throw new AppError("not_found");
  const [hydrated, counters, daily] = await Promise.all([
    posts.hydrate(ctx, [r.post_id]),
    one<{ author_id: string; likes: number; replies: number; reposts: number; views: number }>(ctx.db.get("content"), "SELECT author_id, likes, replies, reposts, views FROM posts WHERE id = ?", r.post_id),
    many<{ day: string; impressions: number }>(ctx.db.get("commerce"), "SELECT day, impressions FROM boost_daily WHERE boost_id = ? ORDER BY day", id),
  ]);
  const author = counters ? await one<{ followers: number }>(ctx.db.get("core"), "SELECT followers FROM accounts WHERE id = ?", counters.author_id) : null;
  return {
    ...summary(r),
    post: hydrated[0] ?? null,
    results: {
      followers: Math.max(0, (author?.followers ?? r.start_followers) - r.start_followers),
      likes: Math.max(0, (counters?.likes ?? 0) - r.start_likes),
      replies: Math.max(0, (counters?.replies ?? 0) - r.start_replies),
      reposts: Math.max(0, (counters?.reposts ?? 0) - r.start_reposts),
      views: Math.max(0, (counters?.views ?? 0) - r.start_views),
      chats: r.chats,
    },
    daily,
  };
}

export async function list(ctx: Ctx, buyerId: string, cursor: string | undefined, limit: number): Promise<Page<BoostSummary>> {
  const c = decodeCursor(cursor);
  const rows = await many<Row>(
    ctx.db.get("commerce"),
    `SELECT ${COLS} FROM boosts INDEXED BY boosts_account WHERE account_id = ? ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    ...(c ? [buyerId, c[0], limit + 1] : [buyerId, limit + 1]),
  );
  const page = rows.slice(0, limit);
  return { items: page.map(summary), next: rows.length > limit ? encodeCursor([page[page.length - 1]!.id]) : null };
}

/** Admin console: every boost, newest first, or only running ones */
export async function adminList(ctx: Ctx, activeOnly: boolean, cursor: string | undefined, limit: number): Promise<Page<AdminBoostRow>> {
  const c = decodeCursor(cursor);
  const rows = await many<Row>(
    ctx.db.get("commerce"),
    activeOnly
      ? `SELECT ${COLS} FROM boosts WHERE status = 'active' ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`
      : `SELECT ${COLS} FROM boosts INDEXED BY boosts_all ${c ? "WHERE id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    ...(c ? [c[0], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const postIds = [...new Set(page.map((r) => r.post_id))];
  const [who, found] = await Promise.all([
    accounts.summaries(ctx, page.map((r) => r.account_id)),
    postIds.length ? many<{ id: string; text: string; media: string }>(ctx.db.get("content"), `SELECT id, text, media FROM posts WHERE id IN (${placeholders(postIds.length)})`, ...postIds) : [],
  ]);
  const thumb = (media: string) => {
    const m = (JSON.parse(media) as Array<{ key: string; kind: string; poster?: string | null }>)[0];
    const key = m?.kind === "image" ? m.key : m?.poster;
    return key ? ctx.media.publicUrl(key) : null;
  };
  const postOf = new Map(found.map((p) => [p.id, { text: p.text, thumb: thumb(p.media) }]));
  return {
    items: page.map((r) => ({ ...summary(r), account: who.get(r.account_id) ?? null, post: postOf.get(r.post_id) ?? null })),
    next: rows.length > limit ? encodeCursor([page[page.length - 1]!.id]) : null,
  };
}

/** Boosts page header. Today's points used are each boost's budget pro rata to the impressions served today. */
export async function adminStats(ctx: Ctx): Promise<BoostStats> {
  const db = ctx.db.get("commerce");
  const [active, today, s] = await Promise.all([
    one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM boosts INDEXED BY boosts_active WHERE status = 'active'"),
    one<{ served: number | null; spent: number | null }>(
      db,
      "SELECT SUM(d.impressions) AS served, SUM(d.impressions * 1.0 * b.budget / b.impressions) AS spent FROM boost_daily d INDEXED BY boost_daily_day JOIN boosts b ON b.id = d.boost_id WHERE d.day = ?",
      new Date(ctx.now).toISOString().slice(0, 10),
    ),
    settings(ctx),
  ]);
  return { active: active?.n ?? 0, servedToday: today?.served ?? 0, spentToday: Math.round(today?.spent ?? 0), pointsPer1000: s.pointsPer1000 };
}

/** Staff stop a running boost; like a cancel by the buyer, the unserved part goes back to them. */
export async function adminStop(ctx: Ctx, id: string): Promise<void> {
  const r = await row(ctx, id);
  if (!r) throw new AppError("not_found");
  if (r.status !== "active") throw new AppError("conflict");
  await finish(ctx, r, "canceled");
}

/** The buyer stops a running boost; the points for impressions not served are refunded. */
export async function cancel(ctx: Ctx, buyerId: string, id: string): Promise<BoostView> {
  const r = await row(ctx, id);
  if (!r || r.account_id !== buyerId) throw new AppError("not_found");
  if (r.status !== "active") throw new AppError("conflict");
  await finish(ctx, r, "canceled");
  return view(ctx, buyerId, id);
}

/**
 * Ends a boost once: the status update is the guard, and the refund rows run only if it changed the row, so a
 * concurrent cancel and settle refund once. The refund goes back as bought points.
 */
async function finish(ctx: Ctx, r: Row, status: "completed" | "canceled"): Promise<void> {
  const db = ctx.db.primary("commerce");
  const spent = spentFor(r);
  const refund = r.budget - spent;
  const stmts = [stmt(db, "UPDATE boosts SET status = ?, spent = ?, ended_at = ? WHERE id = ? AND status = 'active'", status, spent, ctx.now, r.id)];
  if (refund > 0) {
    stmts.push(
      stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'balance', 'refund', 'boost', ?, ?, ? WHERE changes() = 1", newId(ctx.now), r.account_id, refund, r.id, `boost-refund:${r.id}`, ctx.now),
      stmt(
        db,
        `INSERT INTO points_balance (account_id, balance, updated_at) SELECT ?, ?, ? WHERE changes() = 1
         ON CONFLICT(account_id) DO UPDATE SET balance = balance + excluded.balance, updated_at = excluded.updated_at`,
        r.account_id, refund, ctx.now,
      ),
    );
  }
  const [upd] = await batch(db, stmts);
  if (!upd?.meta.changes) return;
  await posts.setBoostUntil(ctx, r.post_id, null);
  await ctx.jobs.dispatch({ type: "notify", accountId: r.account_id, kind: "boost_ended", actorId: "", subjectId: r.id });
}

/** Minute cron: end boosts whose impressions are served or whose time is up. Returns how many ended. */
export async function settle(ctx: Ctx, limit = 100): Promise<number> {
  const db = ctx.db.primary("commerce");
  const rows = await many<Row>(db, `SELECT ${COLS} FROM boosts INDEXED BY boosts_active WHERE status = 'active' AND (ends_at <= ? OR served >= impressions) LIMIT ?`, ctx.now, limit);
  for (const r of rows) await finish(ctx, r, "completed");
  return rows.length;
}
