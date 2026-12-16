/**
 * Creator heat pool. Every UTC month, share × the platform's fees of that month (in points) is paid to creator-program
 * members and their Characters by heat score: distinct people who liked, bookmarked, replied to, reposted, quoted or
 * saw their posts, followed them, or finished an episode of a series they own or lead (heat_engagers, written by the
 * recommend.signal and posts.viewed jobs). People restricted or suspended in the month and the creator's own family (the operator and
 * its Characters) count for nothing; creators with a takedown or rate limit in the month get no share.
 *
 * A run computes the allocations once (computed_at) and pays them a page per job, each credit an earnings credit held
 * like any other (ledger reason heat_pool, idem key heat:<month>:<account>), so a rerun pays the same amounts once.
 */
import { HEAT_KINDS, type HeatKind, type HeatPoolAllocationView, type HeatPoolRunView, type HeatWeights, type Page } from "@app/contracts";
import { AppError, csvLine, decodeCursor, encodeCursor, type Job } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import * as analytics from "../analytics/index.ts";
import * as commerce from "../commerce/index.ts";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";

const DAY = 86_400_000;
/** Rate limits are hours or days long; one that ended more than this before the month began is not looked at */
const PENALTY_LOOKBACK = 90 * DAY;
const CHUNK = 200;
const PAY_PAGE = 100;

export function monthOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}

/** [start, end) of a UTC month in ms */
export function monthRange(month: string): [number, number] {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return [Date.UTC(y, m - 1, 1), Date.UTC(y, m, 1)];
}

export function previousMonth(month: string): string {
  return monthOf(monthRange(month)[0] - 1);
}

export interface HeatSettings {
  enabled: boolean;
  share: number;
  goldShare: number;
  minPoints: number;
  maxPoints: number;
  minScore: number;
  weights: HeatWeights;
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

export async function heatSettings(ctx: Ctx): Promise<HeatSettings> {
  const get = <K extends keyof typeof CONFIG_DEFAULTS>(k: K) => ctx.config.get<(typeof CONFIG_DEFAULTS)[K]>(k, CONFIG_DEFAULTS[k]);
  const [enabled, share, goldShare, minPoints, maxPoints, minScore, weights] = await Promise.all([
    ctx.config.get<boolean>("creator.heat_pool.enabled", CONFIG_DEFAULTS["creator.heat_pool.enabled"]),
    get("creator.heat_pool.share"),
    get("creator.heat_pool.gold_share"),
    get("creator.heat_pool.min_points"),
    get("creator.heat_pool.max_points"),
    get("creator.heat_pool.min_score"),
    get("creator.heat_pool.weights"),
  ]);
  return {
    enabled: enabled !== false,
    share: clamp01(Number(share)),
    goldShare: clamp01(Number(goldShare)),
    minPoints: Math.max(0, Math.floor(Number(minPoints) || 0)),
    maxPoints: Math.max(0, Math.floor(Number(maxPoints) || 0)),
    minScore: Math.max(0, Number(minScore) || 0),
    weights: { ...CONFIG_DEFAULTS["creator.heat_pool.weights"], ...weights },
  };
}

/**
 * The points shared out from `revenue`, the month's pool input in points. Today that is the platform's fees; ad
 * revenue, once there is any, is one more addend of it. Never more than the revenue unless min_points says so.
 */
export function poolSize(revenue: number, s: Pick<HeatSettings, "share" | "minPoints" | "maxPoints">): number {
  const input = Math.max(0, Math.floor(revenue));
  return Math.max(Math.min(Math.floor(input * s.share), s.maxPoints, input), s.minPoints);
}

// ---------- Recording ----------

const KIND_OF_SIGNAL: Partial<Record<Extract<Job, { type: "recommend.signal" }>["signal"], HeatKind>> = {
  like: "like",
  bookmark: "bookmark",
  reply: "reply",
  repost: "repost",
  follow: "follow",
  watched: "watch",
};

/**
 * One interaction toward the heat of whose content it was (recommend.signal job). Each person counts once per month,
 * kind and account; one's own content never counts.
 */
export async function recordHeat(ctx: Ctx, job: Extract<Job, { type: "recommend.signal" }>): Promise<void> {
  const kind = KIND_OF_SIGNAL[job.signal];
  if (!kind || !(await heatSettings(ctx)).enabled) return;
  const db = ctx.db.get("content");
  const month = monthOf(ctx.now);
  const insert = "INSERT OR IGNORE INTO heat_engagers (month, account_id, kind, engager_id)";
  if (job.subject === "account") {
    if (job.id !== job.accountId) await run(db, `${insert} VALUES (?, ?, ?, ?)`, month, job.id, kind, job.accountId);
  } else if (job.subject === "post") {
    await run(db, `${insert} SELECT ?, author_id, ?, ? FROM posts WHERE id = ? AND status = 'published' AND author_id <> ?`, month, kind, job.accountId, job.id, job.accountId);
  } else if (job.subject === "series") {
    await run(
      db,
      `${insert} SELECT ?1, a, ?2, ?3 FROM (SELECT owner_id AS a FROM series WHERE id = ?4 UNION SELECT lead_id FROM series WHERE id = ?4) WHERE a IS NOT NULL AND a <> ?3`,
      month, kind, job.accountId, job.id,
    );
  }
}

/**
 * Views (posts.viewed job): the viewer counts once per month toward each author in the batch. Only program members
 * and their Characters are written, so the table does not grow with every view on the platform; views from before
 * an author joined the program in the month are not counted.
 */
export async function recordViewHeat(ctx: Ctx, viewerId: string, authorIds: string[]): Promise<void> {
  const ids = [...new Set(authorIds)].filter((id) => id !== viewerId);
  if (!ids.length || !(await heatSettings(ctx)).enabled) return;
  const members = await many<{ id: string }>(
    ctx.db.get("core"),
    `SELECT a.id FROM accounts a WHERE a.id IN (SELECT value FROM json_each(?))
       AND EXISTS (SELECT 1 FROM creator_program p WHERE p.account_id IN (a.id, a.owner_id) AND p.status = 'approved')`,
    JSON.stringify(ids),
  );
  if (!members.length) return;
  await run(
    ctx.db.get("content"),
    "INSERT OR IGNORE INTO heat_engagers (month, account_id, kind, engager_id) SELECT ?, value, 'view', ? FROM json_each(?)",
    monthOf(ctx.now),
    viewerId,
    JSON.stringify(members.map((m) => m.id)),
  );
}

// ---------- Runs ----------

interface RunRow {
  month: string;
  status: HeatPoolRunView["status"];
  revenue: number;
  share: number;
  gold_share: number;
  pool: number;
  total_score: number;
  recipients: number;
  paid: number;
  computed_at: number | null;
  error: string | null;
  started_at: number;
  finished_at: number | null;
}

const runView = (r: RunRow): HeatPoolRunView => ({
  month: r.month,
  status: r.status,
  revenue: r.revenue,
  share: r.share,
  goldShare: r.gold_share,
  pool: r.pool,
  totalScore: r.total_score,
  recipients: r.recipients,
  paid: r.paid,
  error: r.error,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

/** Hourly: once the previous month's last day is rolled up (from 01:00 UTC on the 1st), queue its run if it has none. */
export async function dueHeatPool(ctx: Ctx): Promise<void> {
  const d = new Date(ctx.now);
  if (d.getUTCDate() === 1 && d.getUTCHours() < 1) return;
  if (!(await heatSettings(ctx)).enabled) return;
  const month = previousMonth(monthOf(ctx.now));
  if (await one(ctx.db.get("commerce"), "SELECT 1 AS x FROM heat_pool_runs WHERE month = ?", month)) return;
  await ctx.jobs.dispatch({ type: "creator.heat_pool", month });
}

/** Staff rerun of a month that failed, or that never ran (the pool was off). A finished or running month is a conflict. */
export async function requestHeatRun(ctx: Ctx, month: string): Promise<void> {
  if (month >= monthOf(ctx.now)) throw new AppError("bad_request");
  if (!(await heatSettings(ctx)).enabled) throw new AppError("heat_pool_disabled");
  const r = await one<{ status: string }>(ctx.db.primary("commerce"), "SELECT status FROM heat_pool_runs WHERE month = ?", month);
  if (r && r.status !== "failed") throw new AppError("conflict");
  await ctx.jobs.dispatch({ type: "creator.heat_pool", month });
}

/**
 * The creator.heat_pool job: computes the month's allocations unless they exist, then pays one page and queues
 * itself for the next. A failure marks the run failed (staff can rerun it) and goes back to the queue.
 */
export async function runHeatPool(ctx: Ctx, month: string): Promise<void> {
  if (month >= monthOf(ctx.now)) return;
  const db = ctx.db.primary("commerce");
  const existing = await one<RunRow>(db, "SELECT * FROM heat_pool_runs WHERE month = ?", month);
  if (existing?.status === "done") return;
  await run(
    db,
    `INSERT INTO heat_pool_runs (month, status, started_at) VALUES (?, 'running', ?)
     ON CONFLICT(month) DO UPDATE SET status = 'running', error = NULL WHERE status <> 'done'`,
    month,
    ctx.now,
  );
  try {
    if (!existing?.computed_at) await compute(ctx, month);
    const more = await payPage(ctx, month);
    if (more) {
      await ctx.jobs.dispatch({ type: "creator.heat_pool", month });
      return;
    }
    await run(
      db,
      `UPDATE heat_pool_runs SET status = 'done', finished_at = ?2,
         paid = (SELECT COALESCE(SUM(points), 0) FROM heat_pool_allocations WHERE month = ?1 AND paid_at IS NOT NULL)
       WHERE month = ?1`,
      month,
      ctx.now,
    );
  } catch (e) {
    await run(db, "UPDATE heat_pool_runs SET status = 'failed', error = ? WHERE month = ?", String(e).slice(0, 500), month);
    throw e;
  }
}

interface Candidate {
  id: string;
  family: string;
  gold: boolean;
  active: boolean;
}

/** Approved operators and every account they own (any status: they are the family), by id */
async function candidates(ctx: Ctx): Promise<Map<string, Candidate>> {
  const core = ctx.db.get("core");
  const ops = (await many<{ account_id: string }>(core, "SELECT account_id FROM creator_program WHERE status = 'approved'")).map((r) => r.account_id);
  const out = new Map<string, Candidate>();
  for (let i = 0; i < ops.length; i += 500) {
    const ids = JSON.stringify(ops.slice(i, i + 500));
    const rows = await many<{ id: string; owner_id: string | null; status: string; verified: string | null }>(
      core,
      `SELECT id, owner_id, status, verified FROM accounts WHERE id IN (SELECT value FROM json_each(?1))
       UNION ALL SELECT id, owner_id, status, verified FROM accounts INDEXED BY accounts_owner WHERE owner_id IN (SELECT value FROM json_each(?1))`,
      ids,
    );
    for (const r of rows) out.set(r.id, { id: r.id, family: r.owner_id ?? r.id, gold: r.verified === "gold", active: r.status === "active" });
  }
  // A Character removed from the program on its own (a row of its own that is not approved) is out
  const own = await many<{ account_id: string }>(core, "SELECT account_id FROM creator_program WHERE status <> 'approved'");
  for (const r of own) {
    const c = out.get(r.account_id);
    if (c && c.family !== c.id) c.active = false;
  }
  return out;
}

/** Restricted or suspended in the month (their engagement is ignored), and accounts with a takedown or rate limit in it */
async function penalties(ctx: Ctx, start: number, end: number): Promise<{ ignored: Set<string>; struck: Set<string> }> {
  const rows = await many<{ account_id: string; kind: string; until: number | null; created_at: number }>(
    ctx.db.get("core"),
    `SELECT account_id, kind, until, created_at FROM account_penalties INDEXED BY account_penalties_window
     WHERE kind IN ('restrict', 'suspend', 'takedown') AND reversed_at IS NULL AND created_at >= ? AND created_at < ?`,
    start - PENALTY_LOOKBACK,
    end,
  );
  const ignored = new Set<string>();
  const struck = new Set<string>();
  for (const r of rows) {
    const inMonth = r.created_at >= start;
    if ((r.kind === "restrict" && (r.until ?? end) > start) || (r.kind === "suspend" && inMonth)) ignored.add(r.account_id);
    if (inMonth && (r.kind === "takedown" || r.kind === "restrict")) struck.add(r.account_id);
  }
  return { ignored, struck };
}

async function compute(ctx: Ctx, month: string): Promise<void> {
  const [start, end] = monthRange(month);
  const s = await heatSettings(ctx);
  const lastDay = analytics.utcDay(end - 1);
  // The hourly rollup of the month's last day may be an hour behind
  await analytics.rollup(ctx, lastDay);
  const [revenue, all, pen] = await Promise.all([analytics.platformFees(ctx, analytics.utcDay(start), lastDay), candidates(ctx), penalties(ctx, start, end)]);
  const struckFamilies = new Set([...pen.struck].flatMap((id) => (all.get(id) ? [all.get(id)!.family] : [])));
  const eligible = [...all.values()].filter((c) => c.active && all.get(c.family)?.active && !struckFamilies.has(c.family));
  const members = new Map<string, string[]>();
  for (const c of all.values()) members.set(c.family, [...(members.get(c.family) ?? []), c.id]);
  const ignored = JSON.stringify([...pen.ignored]);
  const content = ctx.db.get("content");
  const scored: Array<{ c: Candidate; counts: Partial<Record<HeatKind, number>>; score: number; weight: number }> = [];
  for (let i = 0; i < eligible.length; i += CHUNK) {
    const chunk = eligible.slice(i, i + CHUNK);
    const ids = JSON.stringify(chunk.map((c) => c.id));
    const family = JSON.stringify([...new Set(chunk.flatMap((c) => members.get(c.family) ?? []))]);
    const [counts, self] = await Promise.all([
      many<{ account_id: string; kind: HeatKind; n: number }>(
        content,
        `SELECT account_id, kind, COUNT(*) AS n FROM heat_engagers WHERE month = ? AND account_id IN (SELECT value FROM json_each(?))
           AND engager_id NOT IN (SELECT value FROM json_each(?)) GROUP BY account_id, kind`,
        month, ids, ignored,
      ),
      many<{ account_id: string; kind: HeatKind; engager_id: string }>(
        content,
        `SELECT account_id, kind, engager_id FROM heat_engagers WHERE month = ? AND account_id IN (SELECT value FROM json_each(?))
           AND engager_id IN (SELECT value FROM json_each(?)) AND engager_id NOT IN (SELECT value FROM json_each(?))`,
        month, ids, family, ignored,
      ),
    ]);
    const by = new Map<string, Partial<Record<HeatKind, number>>>();
    for (const r of counts) by.set(r.account_id, { ...by.get(r.account_id), [r.kind]: r.n });
    for (const r of self) {
      if (all.get(r.engager_id)?.family !== all.get(r.account_id)?.family) continue;
      const m = by.get(r.account_id)!;
      m[r.kind] = (m[r.kind] ?? 0) - 1;
    }
    for (const c of chunk) {
      const n = Object.fromEntries(Object.entries(by.get(c.id) ?? {}).filter(([, v]) => v > 0)) as Partial<Record<HeatKind, number>>;
      const score = HEAT_KINDS.reduce((sum, k) => sum + (n[k] ?? 0) * Math.max(0, s.weights[k] ?? 0), 0);
      if (score <= 0 || score < s.minScore) continue;
      scored.push({ c, counts: n, score, weight: c.gold && s.share > 0 ? s.goldShare / s.share : 1 });
    }
  }
  const total = scored.reduce((n, x) => n + x.score * x.weight, 0);
  const pool = scored.length ? poolSize(revenue, s) : 0;
  const db = ctx.db.primary("commerce");
  const notComputed = "(SELECT computed_at FROM heat_pool_runs WHERE month = ?1) IS NULL";
  await run(db, `DELETE FROM heat_pool_allocations WHERE month = ?1 AND ${notComputed}`, month);
  const rows = scored.map((x) =>
    stmt(
      db,
      `INSERT OR REPLACE INTO heat_pool_allocations (month, account_id, counts, score, weight, points) SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE ${notComputed}`,
      month, x.c.id, JSON.stringify(x.counts), x.score, x.weight, total > 0 ? Math.floor((pool * x.score * x.weight) / total) : 0,
    ),
  );
  for (let i = 0; i < rows.length; i += 100) await batch(db, rows.slice(i, i + 100));
  await run(
    db,
    `UPDATE heat_pool_runs SET revenue = ?2, share = ?3, gold_share = ?4, pool = ?5, total_score = ?6, computed_at = ?7,
       recipients = (SELECT COUNT(*) FROM heat_pool_allocations WHERE month = ?1 AND points > 0)
     WHERE month = ?1 AND computed_at IS NULL`,
    month, revenue, s.share, s.goldShare, pool, total, ctx.now,
  );
}

/** Credits one page of unpaid allocations; true when more are left */
async function payPage(ctx: Ctx, month: string): Promise<boolean> {
  const db = ctx.db.primary("commerce");
  const page = await many<{ account_id: string; points: number }>(
    db,
    "SELECT account_id, points FROM heat_pool_allocations INDEXED BY heat_pool_allocations_unpaid WHERE month = ? AND paid_at IS NULL AND points > 0 LIMIT ?",
    month,
    PAY_PAGE + 1,
  );
  for (const a of page.slice(0, PAY_PAGE)) {
    const hold = await commerce.holdFor(ctx, a.account_id);
    const credit = commerce.earnStatements(db, ctx.now, { accountId: a.account_id, points: a.points, reason: "heat_pool", ref: { type: "heat_pool", id: month }, idemKey: `heat:${month}:${a.account_id}`, holdDays: hold.days });
    const results = await batch(db, [
      ...credit.statements,
      stmt(db, "UPDATE heat_pool_allocations SET paid_at = ? WHERE month = ? AND account_id = ? AND paid_at IS NULL", ctx.now, month, a.account_id),
    ]);
    if (results.at(-1)?.meta.changes) await ctx.jobs.dispatch({ type: "notify", accountId: a.account_id, kind: "heat_pool_paid", actorId: "", subjectId: `${month}:${a.points}` });
  }
  return page.length > PAY_PAGE;
}

/** 10-minute cron: drop one slice of heat rows older than the previous month once their month is computed (or long gone) */
export async function pruneHeat(ctx: Ctx): Promise<void> {
  const content = ctx.db.get("content");
  const keep = previousMonth(monthOf(ctx.now));
  const oldest = await one<{ month: string }>(content, "SELECT month FROM heat_engagers WHERE month < ? ORDER BY month LIMIT 1", keep);
  if (!oldest) return;
  if (oldest.month >= previousMonth(previousMonth(keep))) {
    const r = await one<{ computed_at: number | null }>(ctx.db.get("commerce"), "SELECT computed_at FROM heat_pool_runs WHERE month = ?", oldest.month);
    if (!r?.computed_at) return;
  }
  await run(
    content,
    "DELETE FROM heat_engagers WHERE (month, account_id, kind, engager_id) IN (SELECT month, account_id, kind, engager_id FROM heat_engagers WHERE month = ? LIMIT 5000)",
    oldest.month,
  );
}

// ---------- Admin ----------

export async function heatRuns(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<HeatPoolRunView>> {
  const rows = await many<RunRow>(
    ctx.db.get("commerce"),
    `SELECT * FROM heat_pool_runs ${cursor ? "WHERE month < ?" : ""} ORDER BY month DESC LIMIT ?`,
    ...(cursor ? [cursor, limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  return { items: page.map(runView), next: rows.length > limit ? (page.at(-1)?.month ?? null) : null };
}

export async function heatRun(ctx: Ctx, month: string): Promise<HeatPoolRunView | null> {
  const r = await one<RunRow>(ctx.db.get("commerce"), "SELECT * FROM heat_pool_runs WHERE month = ?", month);
  return r ? runView(r) : null;
}

type AllocationRow = { account_id: string; counts: string; score: number; weight: number; points: number; paid_at: number | null };

async function allocationRows(ctx: Ctx, month: string, cursor: string | undefined, limit: number): Promise<{ rows: AllocationRow[]; next: string | null }> {
  const c = decodeCursor(cursor);
  const rows = await many<AllocationRow>(
    ctx.db.get("commerce"),
    `SELECT account_id, counts, score, weight, points, paid_at FROM heat_pool_allocations INDEXED BY heat_pool_allocations_rank
     WHERE month = ? ${c ? "AND (points < ? OR (points = ? AND account_id > ?))" : ""}
     ORDER BY points DESC, account_id LIMIT ?`,
    ...(c ? [month, Number(c[0]), Number(c[0]), c[1], limit + 1] : [month, limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { rows: page, next: rows.length > limit && last ? encodeCursor([String(last.points), last.account_id]) : null };
}

/** A run's allocations, largest first */
export async function heatAllocations(ctx: Ctx, month: string, cursor: string | undefined, limit: number, names: (ids: string[]) => Promise<Map<string, string | null>>): Promise<Page<HeatPoolAllocationView>> {
  const { rows, next } = await allocationRows(ctx, month, cursor, limit);
  const who = await names(rows.map((r) => r.account_id));
  return {
    items: rows.map((r) => ({ account: { id: r.account_id, username: who.get(r.account_id) ?? null }, counts: JSON.parse(r.counts) as HeatPoolAllocationView["counts"], score: r.score, weight: r.weight, points: r.points, paidAt: r.paid_at })),
    next,
  };
}

export async function* heatAllocationsCsv(ctx: Ctx, month: string): AsyncGenerator<string> {
  yield csvLine(["month", "account_id", ...HEAT_KINDS, "score", "weight", "points", "paid_at"]);
  let cursor: string | undefined;
  for (;;) {
    const { rows, next } = await allocationRows(ctx, month, cursor, 500);
    yield rows
      .map((r) => {
        const n = JSON.parse(r.counts) as Partial<Record<HeatKind, number>>;
        return csvLine([month, r.account_id, ...HEAT_KINDS.map((k) => n[k] ?? 0), r.score, r.weight, r.points, r.paid_at ? new Date(r.paid_at).toISOString() : ""]);
      })
      .join("");
    if (!next) return;
    cursor = next;
  }
}
