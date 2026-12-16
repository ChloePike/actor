/**
 * Generation cost. The jobs Worker (the only one that calls models) collects each call's usage in memory and writes
 * one upsert per (day, purpose, model) and per Character after each queue batch and cron run. Cost uses the
 * provider's own figure when it reports one, else the unit prices in `ai.prices`. Budgets (`ai.budget`) are checked
 * by the 10-minute cron; each overrun is recorded once per day and emailed to admins.
 */
import type { CostAlertView, CostBudget, CostReport, ModelPrice, ModelUsageRow } from "@app/contracts";
import { idFloor } from "@app/core";
import { batch, many, one, placeholders, run, stmt } from "@app/db";
import type { ModelCall } from "@app/model";
import type { Ctx } from "../context.ts";

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** micro-USD to USD cents */
const cents = (micros: number) => Math.round(micros / 10_000);

/** A text, embedding or media call as the model layer reports it; media calls carry only a cost */
export type CostedCall = Pick<ModelCall, "model" | "served" | "ok"> & { purpose: string; usage?: Partial<NonNullable<ModelCall["usage"]>> };
export interface UsageEntry { call: CostedCall; characterId?: string; at: number }

export function callCostMicros(call: CostedCall, prices: Record<string, ModelPrice>): number {
  if (call.usage?.costUsd !== undefined) return Math.round(call.usage.costUsd * 1e6);
  const p = (call.served && prices[call.served]) || prices[call.model];
  if (!p) return 0;
  const inTok = call.usage?.inputTokens ?? 0;
  const outTok = call.usage?.outputTokens ?? 0;
  return Math.round((p.perCall ?? 0) * 1e6 + inTok * (p.inputPerM ?? 0) + outTok * (p.outputPerM ?? 0));
}

/** Sums a batch of calls into the rows flushUsage writes. */
export function summarize(entries: UsageEntry[], prices: Record<string, ModelPrice>) {
  const routes = new Map<string, { day: string; purpose: string; model: string; calls: number; failures: number; input: number; output: number; cost: number }>();
  const characters = new Map<string, { day: string; id: string; cost: number }>();
  for (const e of entries) {
    const d = day(e.at);
    const cost = callCostMicros(e.call, prices);
    const model = e.call.served ?? e.call.model;
    const key = `${d}|${e.call.purpose}|${model}`;
    const r = routes.get(key) ?? { day: d, purpose: e.call.purpose, model, calls: 0, failures: 0, input: 0, output: 0, cost: 0 };
    r.calls += 1;
    if (!e.call.ok) r.failures += 1;
    r.input += e.call.usage?.inputTokens ?? 0;
    r.output += e.call.usage?.outputTokens ?? 0;
    r.cost += cost;
    routes.set(key, r);
    if (e.characterId && cost) {
      const ck = `${d}|${e.characterId}`;
      const c = characters.get(ck) ?? { day: d, id: e.characterId, cost: 0 };
      c.cost += cost;
      characters.set(ck, c);
    }
  }
  return { routes: [...routes.values()], characters: [...characters.values()] };
}

export async function flushUsage(ctx: Ctx, entries: UsageEntry[]): Promise<void> {
  if (!entries.length) return;
  const prices = await ctx.config.get<Record<string, ModelPrice>>("ai.prices", {});
  const { routes, characters } = summarize(entries, prices);
  const db = ctx.db.get("core");
  await batch(db, [
    ...routes.map((r) =>
      stmt(
        db,
        `INSERT INTO model_usage_daily (day, purpose, model, calls, failures, input_tokens, output_tokens, cost_micros) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(day, purpose, model) DO UPDATE SET calls = calls + excluded.calls, failures = failures + excluded.failures,
           input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens, cost_micros = cost_micros + excluded.cost_micros`,
        r.day, r.purpose, r.model, r.calls, r.failures, r.input, r.output, r.cost,
      ),
    ),
    ...characters.map((c) =>
      stmt(db, "INSERT INTO character_cost_daily (day, character_id, cost_micros) VALUES (?, ?, ?) ON CONFLICT(day, character_id) DO UPDATE SET cost_micros = cost_micros + excluded.cost_micros", c.day, c.id, c.cost),
    ),
  ]);
}

export const DEFAULT_BUDGET: CostBudget = { dailyUsd: 100, perCharacterDailyUsd: 4 };

/**
 * Records today's overruns (once per scope and day) and returns the new ones, so the caller can tell staff.
 * The per-Character check reads only the Characters above the limit, through the (day, cost) index.
 */
export async function checkBudgets(ctx: Ctx): Promise<CostAlertView[]> {
  const budget = { ...DEFAULT_BUDGET, ...(await ctx.config.get<Partial<CostBudget>>("ai.budget", {})) };
  const today = day(ctx.now);
  const db = ctx.db.get("core");
  const found: Array<{ scope: string; cost: number; limit: number }> = [];
  if (budget.dailyUsd > 0) {
    const t = await one<{ cost: number | null }>(db, "SELECT SUM(cost_micros) AS cost FROM model_usage_daily WHERE day = ?", today);
    const limit = Math.round(budget.dailyUsd * 1e6);
    if ((t?.cost ?? 0) > limit) found.push({ scope: "total", cost: t!.cost!, limit });
  }
  if (budget.perCharacterDailyUsd > 0) {
    const limit = Math.round(budget.perCharacterDailyUsd * 1e6);
    const over = await many<{ character_id: string; cost_micros: number }>(db, "SELECT character_id, cost_micros FROM character_cost_daily WHERE day = ? AND cost_micros > ? ORDER BY cost_micros DESC LIMIT 50", today, limit);
    for (const o of over) found.push({ scope: o.character_id, cost: o.cost_micros, limit });
  }
  if (!found.length) return [];
  const results = await batch(
    db,
    found.map((f) => stmt(db, "INSERT INTO cost_alerts (day, scope, cost_micros, limit_micros, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(day, scope) DO NOTHING RETURNING scope", today, f.scope, f.cost, f.limit, ctx.now)),
  );
  const fresh = found.filter((_, i) => (results[i]?.results?.length ?? 0) > 0);
  // Over-budget Characters stop producing (like a staff pause) when the rule is on; chat goes on
  const pause = fresh.filter((f) => f.scope !== "total").map((f) => f.scope);
  if (budget.autoPause && pause.length) {
    await run(ctx.db.primary("core"), `UPDATE characters SET production_paused_at = ? WHERE account_id IN (${placeholders(pause.length)}) AND production_paused_at IS NULL`, ctx.now, ...pause);
  }
  return toViews(ctx, fresh.map((f) => ({ day: today, scope: f.scope, cost_micros: f.cost, limit_micros: f.limit, created_at: ctx.now })));
}

type AlertRow = { day: string; scope: string; cost_micros: number; limit_micros: number; created_at: number };

async function toViews(ctx: Ctx, rows: AlertRow[]): Promise<CostAlertView[]> {
  const ids = [...new Set(rows.filter((r) => r.scope !== "total").map((r) => r.scope))].slice(0, 100);
  const names = ids.length ? new Map((await many<{ id: string; username: string | null }>(ctx.db.get("core"), `SELECT id, username FROM accounts WHERE id IN (${placeholders(ids.length)})`, ...ids)).map((a) => [a.id, a.username])) : new Map<string, string | null>();
  return rows.map((r) => ({
    day: r.day,
    scope: r.scope === "total" ? "total" : "character",
    character: r.scope === "total" ? null : { id: r.scope, username: names.get(r.scope) ?? null },
    cost: cents(r.cost_micros),
    limit: cents(r.limit_micros),
    createdAt: r.created_at,
  }));
}

/** Alerts since `fromDay` that staff have not dismissed, newest first */
export async function alerts(ctx: Ctx, fromDay: string): Promise<CostAlertView[]> {
  const rows = await many<AlertRow>(ctx.db.get("core"), "SELECT day, scope, cost_micros, limit_micros, created_at FROM cost_alerts WHERE day >= ? AND dismissed_at IS NULL ORDER BY day DESC, cost_micros DESC LIMIT 50", fromDay);
  return toViews(ctx, rows);
}

export async function dismissAlert(ctx: Ctx, alertDay: string, scope: string): Promise<void> {
  await run(ctx.db.get("core"), "UPDATE cost_alerts SET dismissed_at = ? WHERE day = ? AND scope = ?", ctx.now, alertDay, scope);
}

/** Cost over the UTC days from..to (inclusive) */
export async function costReport(ctx: Ctx, from: string, to: string): Promise<CostReport> {
  const db = ctx.db.get("core");
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`) + 86_400_000;
  const [daily, byRoute, top, dau, open, sends, gens] = await Promise.all([
    many<{ day: string; cost: number; calls: number }>(db, "SELECT day, SUM(cost_micros) AS cost, SUM(calls) AS calls FROM model_usage_daily WHERE day >= ? AND day <= ? GROUP BY day ORDER BY day", from, to),
    many<{ purpose: string; model: string; calls: number; failures: number; input: number; output: number; cost: number }>(
      db,
      `SELECT purpose, model, SUM(calls) AS calls, SUM(failures) AS failures, SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cost_micros) AS cost
         FROM model_usage_daily WHERE day >= ? AND day <= ? GROUP BY purpose, model ORDER BY cost DESC, calls DESC`,
      from,
      to,
    ),
    many<{ character_id: string; cost: number }>(db, "SELECT character_id, SUM(cost_micros) AS cost FROM character_cost_daily WHERE day >= ? AND day <= ? GROUP BY character_id ORDER BY cost DESC LIMIT 20", from, to),
    one<{ n: number | null }>(db, "SELECT AVG(value) AS n FROM stats_daily WHERE metric = 'dau' AND day >= ? AND day <= ?", from, to),
    alerts(ctx, from),
    one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM character_asset_sends INDEXED BY character_asset_sends_time WHERE created_at >= ? AND created_at < ?", start, end),
    // Generation ids are time-ordered: the range is a primary key range
    one<{ n: number; sent: number | null }>(db, "SELECT COUNT(*) AS n, SUM(status = 'sent') AS sent FROM chat_asset_generations WHERE id >= ? AND id < ?", idFloor(start), idFloor(end)),
  ]);
  const names = top.length ? new Map((await many<{ id: string; username: string | null }>(db, `SELECT id, username FROM accounts WHERE id IN (${placeholders(top.length)})`, ...top.map((t) => t.character_id))).map((a) => [a.id, a.username])) : new Map<string, string | null>();
  return {
    daily: daily.map((d) => ({ day: d.day, cost: cents(d.cost), calls: d.calls })),
    byRoute: byRoute.map((r): ModelUsageRow => ({ purpose: r.purpose, model: r.model, calls: r.calls, failures: r.failures, inputTokens: r.input, outputTokens: r.output, cost: cents(r.cost) })),
    topCharacters: top.map((t) => ({ character: { id: t.character_id, username: names.get(t.character_id) ?? null }, cost: cents(t.cost) })),
    alerts: open,
    avgDau: Math.round(dau?.n ?? 0),
    assets: { sent: sends?.n ?? 0, generated: gens?.sent ?? 0, requests: (sends?.n ?? 0) - (gens?.sent ?? 0) + (gens?.n ?? 0) },
  };
}

/** Today's cost per Character in USD cents, for the admin Character list */
export async function characterCostsToday(ctx: Ctx, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await many<{ character_id: string; cost_micros: number }>(ctx.db.get("core"), `SELECT character_id, cost_micros FROM character_cost_daily WHERE day = ? AND character_id IN (${placeholders(ids.length)})`, day(ctx.now), ...ids);
  return new Map(rows.map((r) => [r.character_id, cents(r.cost_micros)]));
}
