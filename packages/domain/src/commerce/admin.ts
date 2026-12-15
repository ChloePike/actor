/** Staff tools on money: points grants, complimentary membership, subscription records, the tip ledger. */
import type { AdminSubscriptionView, OrderStats, Page, PayoutStats, SubscriptionSummary, TipLedgerRow } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import type { Ctx } from "../context.ts";
import { credit, spend } from "./index.ts";
import { syncTier } from "./orders.ts";

const DAY_MS = 86_400_000;

/**
 * Grant (positive) or take back (negative) points. Ledger reason admin_adjust, ref = the staff member; the
 * idempotency key comes from the console, so a retried request is recorded once. A take-back never goes below zero.
 */
export async function adminGrant(ctx: Ctx, actorId: string, accountId: string, points: number, idemKey: string): Promise<void> {
  const key = `admin:${accountId}:${idemKey}`;
  const ref = { type: "staff", id: actorId };
  if (points > 0) return credit(ctx, accountId, points, "admin_adjust", ref, key);
  try {
    await spend(ctx, accountId, -points, "admin_adjust", ref, key);
  } catch (e) {
    if (!(e instanceof AppError) && String(e).includes("idem_key")) return;
    throw e;
  }
}

/**
 * Complimentary membership: a period of the tier's shortest plan starting now (provider "admin"), or for tier 0 the
 * end of every running period. Paid periods ended this way are not refunded; refunds go through the order.
 */
export async function adminSetTier(ctx: Ctx, accountId: string, tier: number, days: number | undefined): Promise<number> {
  const db = ctx.db.primary("commerce");
  if (tier === 0) {
    await run(db, "UPDATE subscriptions SET status = 'canceled', current_end = MIN(current_end, ?1) WHERE account_id = ?2 AND status IN ('active', 'past_due') AND current_end > ?1", ctx.now, accountId);
  } else {
    if (!days) throw new AppError("bad_request");
    const plan = await one<{ id: string }>(db, "SELECT id FROM plans WHERE tier = ? ORDER BY period_days LIMIT 1", tier);
    if (!plan) throw new AppError("not_found");
    await run(
      db,
      "INSERT INTO subscriptions (id, account_id, plan_id, status, current_start, current_end, provider, created_at) VALUES (?, ?, ?, 'active', ?, ?, 'admin', ?)",
      newId(ctx.now), accountId, plan.id, ctx.now, ctx.now + days * DAY_MS, ctx.now,
    );
  }
  return syncTier(ctx, accountId);
}

type SubRow = { id: string; account_id: string; plan_id: string; tier: number; status: AdminSubscriptionView["status"]; current_start: number; current_end: number; provider: string; created_at: number };

/** Newest first, cursor = last id. With an account: that account's periods (subscriptions_account). */
export async function adminSubscriptions(
  ctx: Ctx,
  f: { status: AdminSubscriptionView["status"] | "all"; accountId?: string; provider?: string; cursor?: string },
  limit: number,
): Promise<Page<Omit<AdminSubscriptionView, "account"> & { accountId: string }>> {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.status !== "all") (where.push("s.status = ?"), args.push(f.status));
  if (f.accountId) (where.push("s.account_id = ?"), args.push(f.accountId));
  if (f.provider) (where.push("s.provider = ?"), args.push(f.provider));
  const c = decodeCursor(f.cursor);
  if (c) (where.push("s.id < ?"), args.push(c[0]));
  const rows = await many<SubRow>(
    ctx.db.primary("commerce"),
    `SELECT s.id, s.account_id, s.plan_id, p.tier, s.status, s.current_start, s.current_end, s.provider, s.created_at
       FROM subscriptions s JOIN plans p ON p.id = s.plan_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY s.id DESC LIMIT ?`,
    ...args,
    limit + 1,
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({ id: r.id, accountId: r.account_id, planId: r.plan_id, tier: r.tier, status: r.status, start: r.current_start, end: r.current_end, provider: r.provider, createdAt: r.created_at })),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}

/** Running periods per tier, and periods started or ended this calendar month (UTC) */
export async function subscriptionSummary(ctx: Ctx): Promise<SubscriptionSummary> {
  const db = ctx.db.get("commerce");
  const d = new Date(ctx.now);
  const month = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const [active, started, ended] = await Promise.all([
    many<{ tier: number; n: number }>(
      db,
      "SELECT p.tier, COUNT(DISTINCT s.account_id) AS n FROM subscriptions s INDEXED BY subscriptions_renewal JOIN plans p ON p.id = s.plan_id WHERE s.status = 'active' AND s.current_end > ? AND s.current_start <= ? GROUP BY p.tier",
      ctx.now,
      ctx.now,
    ),
    one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM subscriptions WHERE id >= ? AND provider <> 'admin'", month.toString(36).padStart(10, "0")),
    one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM subscriptions INDEXED BY subscriptions_renewal WHERE status IN ('expired', 'canceled') AND current_end >= ? AND current_end <= ?", month, ctx.now),
  ]);
  return { active: Object.fromEntries(active.map((a) => [String(a.tier), a.n])), newThisMonth: started?.n ?? 0, endedThisMonth: ended?.n ?? 0 };
}

/**
 * Tips over the last `days`, newest first (cursor = last id). The fee is what the payer paid minus what the payee
 * earned (tip_received ledger row), so it reflects the rate in force when the tip was sent.
 */
export async function tipLedger(ctx: Ctx, f: { days: number; accountId?: string; cursor?: string }, limit: number): Promise<Page<Omit<TipLedgerRow, "from" | "to"> & { fromId: string; toId: string }>> {
  const since = (ctx.now - f.days * DAY_MS).toString(36).padStart(10, "0");
  const c = decodeCursor(f.cursor);
  const where = ["t.id >= ?"];
  const args: unknown[] = [since];
  if (f.accountId) (where.push("(t.from_id = ? OR t.to_id = ?)"), args.push(f.accountId, f.accountId));
  if (c) (where.push("t.id < ?"), args.push(c[0]));
  const db = ctx.db.get("commerce");
  const rows = await many<{ id: string; from_id: string; to_id: string; points: number; subject: string | null; created_at: number }>(
    db,
    `SELECT t.id, t.from_id, t.to_id, t.points, t.subject, t.created_at FROM tips t WHERE ${where.join(" AND ")} ORDER BY t.id DESC LIMIT ?`,
    ...args,
    limit + 1,
  );
  const page = rows.slice(0, limit);
  // The earn row is written right after the tip (same instant), so each lookup is a tight range on (account_id, id).
  const at = (ms: number) => ms.toString(36).padStart(10, "0");
  const found = await batch(
    db,
    page.map((t) => stmt(db, "SELECT delta FROM points_ledger WHERE account_id = ? AND id >= ? AND id < ? AND reason = 'tip_received' AND ref_id = ?", t.to_id, at(t.created_at), at(t.created_at + 2), t.id)),
  );
  const earned = new Map(page.map((t, i) => [t.id, (found[i]?.results?.[0] as { delta: number } | undefined)?.delta]));
  const last = page[page.length - 1];
  return {
    items: page.map((t) => {
      const net = earned.get(t.id) ?? t.points;
      return { id: t.id, fromId: t.from_id, toId: t.to_id, points: t.points, fee: t.points - net, net, subject: t.subject, createdAt: t.created_at };
    }),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}

const monthStart = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};

/** Orders page header: subscriptions, and USD points packs paid this month and the part of them refunded since */
export async function orderStats(ctx: Ctx): Promise<OrderStats> {
  const month = monthStart(ctx.now);
  const commerce = ctx.db.get("commerce");
  const [subscriptions, paid] = await Promise.all([
    subscriptionSummary(ctx),
    many<{ kind: string; status: string; amount: number; n: number }>(
      commerce,
      "SELECT kind, status, SUM(amount_minor) AS amount, COUNT(*) AS n FROM orders INDEXED BY orders_paid WHERE paid_at >= ? AND currency = 'USD' GROUP BY kind, status",
      month,
    ),
  ]);
  const refunded = paid.filter((p) => p.status === "refunded");
  return {
    subscriptions,
    topupMinor: paid.filter((p) => p.kind === "points" && p.status === "paid").reduce((a, p) => a + p.amount, 0),
    refunds: refunded.reduce((a, p) => a + p.n, 0),
    refundMinor: refunded.reduce((a, p) => a + p.amount, 0),
  };
}

/**
 * Payouts page header. Points flows come from the dashboard's daily rollup (stats_daily "points:<reason>", today's
 * row partial); payouts in USD from the payouts table.
 */
export async function payoutStats(ctx: Ctx): Promise<PayoutStats> {
  const month = monthStart(ctx.now);
  const commerce = ctx.db.get("commerce");
  const [flow, pending, sent] = await Promise.all([
    many<{ metric: string; value: number }>(
      ctx.db.get("core"),
      "SELECT metric, SUM(value) AS value FROM stats_daily WHERE day >= ? AND metric IN ('points:tip_sent', 'points:message_sent', 'points:unlock_paid', 'points:tip_received', 'points:message_received', 'points:unlock_earned') GROUP BY metric",
      new Date(month).toISOString().slice(0, 10),
    ),
    one<{ n: number; amount: number | null }>(commerce, "SELECT COUNT(*) AS n, SUM(amount_minor) AS amount FROM payouts INDEXED BY payouts_status WHERE status = 'requested' AND currency = 'USD'"),
    one<{ amount: number | null }>(commerce, "SELECT SUM(amount_minor - fee_minor) AS amount FROM payouts INDEXED BY payouts_status WHERE status = 'sent' AND updated_at >= ? AND currency = 'USD'", month),
  ]);
  const f = new Map(flow.map((r) => [r.metric.slice("points:".length), r.value]));
  const g = (k: string) => f.get(k) ?? 0;
  const paid = -(g("tip_sent") + g("message_sent") + g("unlock_paid"));
  const cut = paid - (g("tip_received") + g("message_received") + g("unlock_earned"));
  return {
    tips: -g("tip_sent"),
    messages: -g("message_sent"),
    cut,
    cutPct: paid > 0 ? cut / paid : null,
    pending: pending?.n ?? 0,
    pendingMinor: pending?.amount ?? 0,
    sentMinor: sent?.amount ?? 0,
  };
}
