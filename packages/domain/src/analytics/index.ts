/**
 * Dashboard aggregates. Activity is one row per account per UTC day (written on sign-in and on the first session
 * refresh of a day); everything else is counted from the source tables by an hourly rollup into stats_daily, so the
 * dashboard reads a few hundred small rows instead of scanning content. Chat messages are counted by CounterShard
 * (realtime) straight into stats_daily.
 */
import type { DashboardDay, DashboardView } from "@app/contracts";
import { many, one, stmt, batch, run } from "@app/db";
import type { Ctx } from "../context.ts";
import { alerts } from "./costs.ts";

export * from "./costs.ts";
export * from "./export.ts";

const DAY_MS = 86_400_000;

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function dayStart(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

export function addDays(day: string, n: number): string {
  return utcDay(dayStart(day) + n * DAY_MS);
}

/** Lower bound of the time-ordered ids (packages/core newId) created at or after `ms` */
function idAt(ms: number): string {
  return ms.toString(36).padStart(10, "0");
}

/** Idempotent; callers skip it when the account was already seen today (see auth.refreshSession). */
export async function recordActive(ctx: Ctx, accountId: string): Promise<void> {
  await run(ctx.db.get("core"), "INSERT OR IGNORE INTO daily_active (day, account_id) VALUES (?, ?)", utcDay(ctx.now), accountId);
}

/** Splits author ids into Characters and the rest with one query per thousand ids. */
async function characterIds(ctx: Ctx, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await many<{ id: string }>(ctx.db.get("core"), "SELECT a.id FROM json_each(?) j JOIN accounts a ON a.id = j.value WHERE a.kind = 'character'", JSON.stringify(ids.slice(i, i + 1000)));
    for (const r of rows) out.add(r.id);
  }
  return out;
}

function split(rows: Array<{ author_id: string; op: number; n: number }>, characters: Set<string>): { human: number; character: number; operator: number } {
  let human = 0;
  let character = 0;
  let operator = 0;
  for (const r of rows) {
    if (!characters.has(r.author_id)) human += r.n;
    else {
      character += r.n;
      if (r.op) operator += r.n;
    }
  }
  return { human, character, operator };
}

/** Ledger reasons that move points from one account to another; their sum is what the platform kept. */
const PAID = ["tip_sent", "message_sent", "unlock_paid"];
const EARNED = ["tip_received", "message_received", "unlock_earned"];

/**
 * Recompute one day's metrics (the hourly cron runs it for today, and for yesterday in the first hour). Also fills the
 * retention of the cohorts that signed up 1 and 7 days before.
 */
export async function rollup(ctx: Ctx, day: string): Promise<void> {
  const start = dayStart(day);
  const end = start + DAY_MS;
  const core = ctx.db.get("core");
  const content = ctx.db.get("content");
  const commerce = ctx.db.get("commerce");
  const [lo, hi] = [idAt(start), idAt(end)];
  const cohort = (d: string) =>
    one<{ n: number }>(
      core,
      "SELECT COUNT(*) AS n FROM daily_active d JOIN accounts a ON a.id = d.account_id WHERE d.day = ? AND a.kind = 'human' AND a.created_at >= ? AND a.created_at < ?",
      day,
      dayStart(d),
      dayStart(d) + DAY_MS,
    );
  const [signups, characters, dau, wau, d1, d7, posts, stories, episodes, orders, ledger] = await Promise.all([
    one<{ n: number }>(core, "SELECT COUNT(*) AS n FROM accounts WHERE kind = 'human' AND created_at >= ? AND created_at < ? AND status <> 'pending'", start, end),
    one<{ n: number }>(core, "SELECT COUNT(*) AS n FROM accounts WHERE kind = 'character' AND created_at >= ? AND created_at < ?", start, end),
    one<{ n: number }>(core, "SELECT COUNT(*) AS n FROM daily_active WHERE day = ?", day),
    one<{ n: number }>(core, "SELECT COUNT(DISTINCT account_id) AS n FROM daily_active WHERE day > ? AND day <= ?", addDays(day, -7), day),
    cohort(addDays(day, -1)),
    cohort(addDays(day, -7)),
    many<{ author_id: string; reply: number; op: number; n: number }>(
      content,
      "SELECT author_id, kind = 'reply' AS reply, posted_by IS NOT NULL AS op, COUNT(*) AS n FROM posts WHERE id >= ? AND id < ? AND status IN ('published', 'removed') AND kind <> 'repost' GROUP BY author_id, reply, op",
      lo,
      hi,
    ),
    many<{ author_id: string; op: number; n: number }>(content, "SELECT author_id, posted_by IS NOT NULL AS op, COUNT(*) AS n FROM stories WHERE id >= ? AND id < ? GROUP BY author_id, op", lo, hi),
    one<{ n: number }>(content, "SELECT COUNT(*) AS n FROM episodes WHERE id >= ? AND id < ?", lo, hi),
    many<{ kind: string; currency: string; amount: number; n: number }>(
      commerce,
      "SELECT kind, currency, SUM(amount_minor) AS amount, COUNT(*) AS n FROM orders WHERE paid_at >= ? AND paid_at < ? AND status = 'paid' GROUP BY kind, currency",
      start,
      end,
    ),
    many<{ reason: string; delta: number }>(commerce, "SELECT reason, SUM(delta) AS delta FROM points_ledger WHERE id >= ? AND id < ? GROUP BY reason", lo, hi),
  ]);
  const chars = await characterIds(ctx, [...new Set([...posts.map((p) => p.author_id), ...stories.map((s) => s.author_id)])]);
  const p = split(posts.filter((r) => !r.reply), chars);
  const r = split(posts.filter((r) => r.reply), chars);
  const s = split(stories, chars);
  const cents = await ctx.config.get<number>("points.usd_cents_per_point", 1);
  const flow = new Map(ledger.map((l) => [l.reason, l.delta]));
  const sum = (reasons: string[]) => reasons.reduce((a, k) => a + (flow.get(k) ?? 0), 0);
  const usd = (kind: string) => orders.filter((o) => o.kind === kind && o.currency === "USD").reduce((a, o) => a + o.amount, 0);

  const metrics: Record<string, number> = {
    signups: signups?.n ?? 0,
    characters_created: characters?.n ?? 0,
    dau: dau?.n ?? 0,
    wau: wau?.n ?? 0,
    posts_human: p.human,
    posts_character: p.character,
    posts_operator: p.operator,
    replies_human: r.human,
    replies_character: r.character,
    replies_operator: r.operator,
    stories_human: s.human,
    stories_character: s.character,
    stories_operator: s.operator,
    episodes: episodes?.n ?? 0,
    revenue_subscriptions: usd("subscription"),
    revenue_points: usd("points"),
    // What payers paid minus what payees earned is the platform's cut, in points
    revenue_cuts: Math.round((-sum(PAID) - sum(EARNED)) * cents),
    revenue_boost: Math.round(-(flow.get("boost") ?? 0) * cents),
    other_currency_orders: orders.filter((o) => o.currency !== "USD").reduce((a, o) => a + o.n, 0),
  };
  for (const [reason, delta] of flow) metrics[`points:${reason}`] = delta;
  const db = ctx.db.get("core");
  const put = (d: string, metric: string, value: number) => stmt(db, "INSERT INTO stats_daily (day, metric, value) VALUES (?, ?, ?) ON CONFLICT(day, metric) DO UPDATE SET value = excluded.value", d, metric, value);
  await batch(db, [
    ...Object.entries(metrics).map(([k, v]) => put(day, k, v)),
    put(addDays(day, -1), "retained_d1", d1?.n ?? 0),
    put(addDays(day, -7), "retained_d7", d7?.n ?? 0),
  ]);
}

/**
 * The platform's fees in points over the UTC days [from, to] (tips, paid messages, library photos and unlocks: what
 * payers paid minus what payees earned), from the daily rollup's points flows.
 */
export async function platformFees(ctx: Ctx, from: string, to: string): Promise<number> {
  const rows = await many<{ metric: string; value: number }>(
    ctx.db.get("core"),
    "SELECT metric, SUM(value) AS value FROM stats_daily WHERE day >= ? AND day <= ? AND metric IN (SELECT 'points:' || value FROM json_each(?)) GROUP BY metric",
    from,
    to,
    JSON.stringify([...PAID, ...EARNED]),
  );
  return -rows.reduce((n, r) => n + r.value, 0);
}

/** Activity rows are only needed for WAU and 7-day retention. */
export async function pruneActive(ctx: Ctx): Promise<void> {
  await run(ctx.db.get("core"), "DELETE FROM daily_active WHERE day < ?", utcDay(ctx.now - 60 * DAY_MS));
}

/** One run of the hourly cron: today, plus yesterday once its last hour is in. */
export async function hourly(ctx: Ctx): Promise<void> {
  const today = utcDay(ctx.now);
  await rollup(ctx, today);
  if (new Date(ctx.now).getUTCHours() === 0) {
    await rollup(ctx, addDays(today, -1));
    await pruneActive(ctx);
  }
}

export async function dashboard(ctx: Ctx, from: string, to: string): Promise<DashboardView> {
  const db = ctx.db.get("core");
  const [rows, costs, recent] = await Promise.all([
    many<{ day: string; metric: string; value: number }>(db, "SELECT day, metric, value FROM stats_daily WHERE day >= ? AND day <= ?", from, to),
    many<{ day: string; cost: number }>(db, "SELECT day, SUM(cost_micros) AS cost FROM model_usage_daily WHERE day >= ? AND day <= ? GROUP BY day", from, to),
    alerts(ctx, addDays(utcDay(ctx.now), -6)),
  ]);
  const byDay = new Map<string, Map<string, number>>();
  for (const r of rows) {
    let m = byDay.get(r.day);
    if (!m) byDay.set(r.day, (m = new Map()));
    m.set(r.metric, r.value);
  }
  const cost = new Map(costs.map((c) => [c.day, Math.round(c.cost / 10_000)]));
  const days: DashboardDay[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const m = byDay.get(d) ?? new Map<string, number>();
    const g = (k: string) => m.get(k) ?? 0;
    const signups = g("signups");
    const retention = (k: string, after: number) => (signups && addDays(d, after) < utcDay(ctx.now) && m.has(k) ? g(k) / signups : null);
    const points: Record<string, number> = {};
    for (const [k, v] of m) if (k.startsWith("points:")) points[k.slice(7)] = v;
    days.push({
      day: d,
      signups,
      dau: g("dau"),
      wau: g("wau"),
      retainedD1: retention("retained_d1", 1),
      retainedD7: retention("retained_d7", 7),
      posts: { human: g("posts_human"), character: g("posts_character"), operator: g("posts_operator") },
      replies: { human: g("replies_human"), character: g("replies_character"), operator: g("replies_operator") },
      stories: { human: g("stories_human"), character: g("stories_character"), operator: g("stories_operator") },
      episodes: g("episodes"),
      messages: { human: g("messages_human"), character: g("messages_character") },
      revenue: { subscriptions: g("revenue_subscriptions"), points: g("revenue_points"), cuts: g("revenue_cuts"), boost: g("revenue_boost") },
      otherCurrencyOrders: g("other_currency_orders"),
      points,
      cost: cost.get(d) ?? 0,
    });
  }
  return { days, alerts: recent };
}
