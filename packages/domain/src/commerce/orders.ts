/**
 * Orders paid through the local payment provider: points top-ups and membership periods.
 * Prices are resolved on the server; the client only names a SKU. Fulfillment runs from the
 * provider webhook and is idempotent at every step, so the provider may redeliver freely.
 */
import type { AdminOrderView, AdminPlanView, Catalog, CheckoutView, OrderItem, OrderView, Plan, PlanInput, PointsPack, SubscriptionView } from "@app/contracts";
import { AppError, newId, type PaymentEvent } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import type { TierEntitlements } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import { credit } from "./index.ts";
import { settlePayout } from "./payouts.ts";

const DAY_MS = 86_400_000;
const GRANT_EVERY_MS = 30 * DAY_MS;

interface OrderRow { id: string; account_id: string; kind: OrderView["kind"]; sku: string; quantity: number; amount_minor: number; currency: string; status: OrderView["status"]; provider: string; provider_ref: string | null; created_at: number; paid_at: number | null }

export async function catalog(ctx: Ctx): Promise<Catalog> {
  const [packs, plans] = await Promise.all([
    ctx.config.get<PointsPack[]>("points.packs", []),
    many<{ id: string; tier: number; period: "month" | "year"; period_days: number; price_minor: number; currency: string }>(
      ctx.db.get("commerce"),
      "SELECT id, tier, period, period_days, price_minor, currency FROM plans WHERE active = 1 ORDER BY tier, period_days",
    ),
  ]);
  return { packs, plans: plans.map((p) => ({ id: p.id, tier: p.tier, period: p.period, periodDays: p.period_days, priceMinor: p.price_minor, currency: p.currency })) };
}

/** What the provider's checkout page names the purchase; built by the caller in the buyer's language */
export type Describe = (o: { kind: "points"; points: number } | { kind: "subscription"; tier: number; period: Plan["period"] }) => string;

/** Records a pending order, then asks the provider for a hosted checkout */
export async function createOrder(ctx: Ctx, accountId: string, item: OrderItem, opts: { returnUrl: (orderId: string) => string; describe: Describe }): Promise<CheckoutView> {
  const { packs, plans } = await catalog(ctx);
  let sku: string, quantity: number, amountMinor: number, currency: string, description: string;
  if (item.kind === "points") {
    const pack = packs.find((p) => p.sku === item.sku);
    if (!pack) throw new AppError("not_found");
    [sku, quantity, amountMinor, currency] = [pack.sku, pack.points, pack.priceMinor, pack.currency.toUpperCase()];
    description = opts.describe({ kind: "points", points: pack.points });
  } else {
    const plan = plans.find((p) => p.id === item.planId);
    if (!plan) throw new AppError("not_found");
    [sku, quantity, amountMinor, currency] = [plan.id, plan.periodDays, plan.priceMinor, plan.currency.toUpperCase()];
    description = opts.describe({ kind: "subscription", tier: plan.tier, period: plan.period });
  }

  const orderId = newId(ctx.now);
  const db = ctx.db.primary("commerce");
  await run(
    db,
    "INSERT INTO orders (id, account_id, kind, sku, quantity, amount_minor, currency, status, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
    orderId, accountId, item.kind, sku, quantity, amountMinor, currency, ctx.payments.id, ctx.now,
  );
  const { redirectUrl, providerRef } = await ctx.payments.createCheckout({ orderId, amountMinor, currency, description, returnUrl: opts.returnUrl(orderId) });
  await run(db, "UPDATE orders SET provider_ref = ? WHERE id = ?", providerRef, orderId);
  return { orderId, redirectUrl };
}

export async function getOrder(ctx: Ctx, accountId: string, orderId: string): Promise<OrderView> {
  const o = await one<OrderRow>(ctx.db.primary("commerce"), "SELECT * FROM orders WHERE id = ? AND account_id = ?", orderId, accountId);
  if (!o) throw new AppError("not_found");
  return { id: o.id, kind: o.kind, sku: o.sku, quantity: o.quantity, amountMinor: o.amount_minor, currency: o.currency, status: o.status, createdAt: o.created_at, paidAt: o.paid_at };
}

/** Webhook entry point. Events are recorded only after they are fully applied, so a failure is retried by the provider. */
export async function applyPaymentEvent(ctx: Ctx, provider: string, evt: PaymentEvent): Promise<void> {
  const db = ctx.db.primary("commerce");
  if (await one(db, "SELECT 1 FROM payment_events WHERE provider = ? AND event_id = ?", provider, evt.eventId)) return;
  if (evt.kind === "order") await applyOrderEvent(ctx, provider, evt);
  else await settlePayout(ctx, evt.payoutId, evt.status);
  await run(db, "INSERT OR IGNORE INTO payment_events (provider, event_id, order_id, received_at) VALUES (?, ?, ?, ?)", provider, evt.eventId, evt.kind === "order" ? evt.orderId : evt.payoutId, ctx.now);
}

async function applyOrderEvent(ctx: Ctx, provider: string, evt: Extract<PaymentEvent, { kind: "order" }>): Promise<void> {
  const db = ctx.db.primary("commerce");
  const order = await one<OrderRow>(db, "SELECT * FROM orders WHERE id = ?", evt.orderId);
  if (!order || order.provider !== provider) {
    ctx.log.warn("payment.unknown_order", { provider, orderId: evt.orderId });
    return;
  }
  if (evt.status === "paid") {
    if (order.status === "paid" || order.status === "refunded") return;
    if (evt.amountMinor !== order.amount_minor || evt.currency.toUpperCase() !== order.currency.toUpperCase()) {
      ctx.log.error("payment.amount_mismatch", { orderId: order.id, expected: order.amount_minor, got: evt.amountMinor, currency: evt.currency });
      return;
    }
    await fulfill(ctx, order);
    // A failed attempt can still be followed by a successful one on the same checkout
    await run(db, "UPDATE orders SET status = 'paid', paid_at = ? WHERE id = ? AND status IN ('pending', 'failed')", ctx.now, order.id);
  } else if (evt.status === "failed") {
    await run(db, "UPDATE orders SET status = 'failed' WHERE id = ? AND status = 'pending'", order.id);
  } else if (order.status === "paid") {
    await revoke(ctx, order);
    await run(db, "UPDATE orders SET status = 'refunded' WHERE id = ? AND status = 'paid'", order.id);
  }
}

async function fulfill(ctx: Ctx, order: OrderRow): Promise<void> {
  if (order.kind === "points") {
    await credit(ctx, order.account_id, order.quantity, "topup", { type: "order", id: order.id }, `order:${order.id}`);
    return;
  }
  const db = ctx.db.primary("commerce");
  // One statement, so two orders settling at once cannot both start at the same instant.
  // A period stacks after any active period of the same or a higher tier; an upgrade starts now.
  await run(
    db,
    `INSERT OR IGNORE INTO subscriptions (id, account_id, plan_id, status, current_start, current_end, provider, provider_ref, created_at)
     SELECT ?1, ?2, p.id, 'active', s.start, s.start + ?3, ?4, ?5, ?6
     FROM plans p, (SELECT MAX(?6, COALESCE((
       SELECT MAX(x.current_end) FROM subscriptions x JOIN plans xp ON xp.id = x.plan_id
       WHERE x.account_id = ?2 AND x.status = 'active' AND xp.tier >= (SELECT tier FROM plans WHERE id = ?7)), 0)) AS start) s
     WHERE p.id = ?7`,
    order.id, order.account_id, order.quantity * DAY_MS, order.provider, order.provider_ref, ctx.now, order.sku,
  );
  await grantDue(ctx, [order.id]);
  await syncTier(ctx, order.account_id);
}

/**
 * Refund: take back what is left of a top-up (points already spent stay spent) or end the period now.
 * Periods queued after a refunded one move up by the time it no longer covers, so membership has no gap.
 */
async function revoke(ctx: Ctx, order: OrderRow): Promise<void> {
  const db = ctx.db.primary("commerce");
  if (order.kind === "subscription") {
    const sub = await one<{ current_start: number; current_end: number }>(db, "SELECT current_start, current_end FROM subscriptions WHERE id = ? AND status = 'active'", order.id);
    if (!sub) return;
    const removed = Math.max(0, sub.current_end - Math.max(ctx.now, sub.current_start));
    await batch(db, [
      stmt(db, "UPDATE subscriptions SET status = 'canceled', current_end = MIN(current_end, ?) WHERE id = ?", ctx.now, order.id),
      stmt(
        db,
        "UPDATE subscriptions SET current_start = current_start - ?1, current_end = current_end - ?1 WHERE account_id = ?2 AND status = 'active' AND id <> ?3 AND current_start >= ?4",
        removed, order.account_id, order.id, sub.current_end,
      ),
    ]);
    await syncTier(ctx, order.account_id);
    return;
  }
  const key = `refund:${order.id}`;
  await batch(db, [
    stmt(
      db,
      `INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at)
       SELECT ?, account_id, -MIN(balance, ?), 'balance', 'refund', 'order', ?, ?, ? FROM points_balance WHERE account_id = ?`,
      newId(ctx.now), order.quantity, order.id, key, ctx.now, order.account_id,
    ),
    stmt(db, "UPDATE points_balance SET balance = balance + (SELECT delta FROM points_ledger WHERE idem_key = ?), updated_at = ? WHERE account_id = ? AND changes() = 1", key, ctx.now, order.account_id),
  ]).catch((e: unknown) => {
    if (!String(e).includes("idem_key")) throw e; // already refunded
  });
}

/** Membership tier = highest tier with a period covering now. accounts.tier is a cache read into access tokens. */
export async function syncTier(ctx: Ctx, accountId: string): Promise<number> {
  const r = await one<{ tier: number | null }>(
    ctx.db.primary("commerce"),
    `SELECT MAX(p.tier) AS tier FROM subscriptions s JOIN plans p ON p.id = s.plan_id
     WHERE s.account_id = ? AND s.status = 'active' AND s.current_start <= ? AND s.current_end > ?`,
    accountId, ctx.now, ctx.now,
  );
  const tier = r?.tier ?? 0;
  const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
  const blue = tiers[String(tier)]?.blueCheck ? "blue" : null;
  // The blue check follows the subscription; the gold check is set by admins and never touched here
  await run(
    ctx.db.primary("core"),
    `UPDATE accounts SET tier = ?1, verified = CASE WHEN verified = 'gold' THEN 'gold' ELSE ?2 END, updated_at = ?3
     WHERE id = ?4 AND (tier <> ?1 OR (verified IS NOT 'gold' AND verified IS NOT ?2))`,
    tier, blue, ctx.now, accountId,
  );
  return tier;
}

/** Monthly points for running periods: yearly plans get one grant per 30 days */
async function grantDue(ctx: Ctx, ids: string[] | null): Promise<void> {
  const db = ctx.db.primary("commerce");
  // The last condition caps a period at one grant per full 30 days; CAST because bound numbers may arrive as REAL.
  const due = await many<{ id: string; account_id: string; tier: number; grants: number }>(
    db,
    `SELECT s.id, s.account_id, p.tier, s.grants FROM subscriptions s JOIN plans p ON p.id = s.plan_id
     WHERE s.status = 'active' AND s.current_start <= ?1 AND s.current_end > ?1 AND s.current_start + s.grants * ?2 <= ?1
       AND s.grants < MAX(1, CAST((s.current_end - s.current_start) / ?2 AS INTEGER))
     ${ids ? `AND s.id IN (${ids.map(() => "?").join(", ")})` : ""} LIMIT 500`,
    ctx.now, GRANT_EVERY_MS, ...(ids ?? []),
  );
  if (!due.length) return;
  const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
  for (const s of due) {
    const points = tiers[String(s.tier)]?.monthlyPoints ?? 0;
    if (points > 0) await credit(ctx, s.account_id, points, "subscription_grant", { type: "subscription", id: s.id }, `grant:${s.id}:${s.grants}`);
    await run(db, "UPDATE subscriptions SET grants = grants + 1 WHERE id = ? AND grants = ?", s.id, s.grants);
  }
}

/** Cron: expire finished periods, refresh cached tiers, issue monthly grants */
export async function subscriptionTick(ctx: Ctx): Promise<void> {
  const expired = await many<{ account_id: string }>(
    ctx.db.primary("commerce"),
    "UPDATE subscriptions SET status = 'expired' WHERE status IN ('active', 'past_due') AND current_end <= ? RETURNING account_id",
    ctx.now,
  );
  for (const id of new Set(expired.map((r) => r.account_id))) await syncTier(ctx, id);
  await grantDue(ctx, null);
}

/** Running and queued periods, for the membership screen */
export async function subscriptionsOf(ctx: Ctx, accountId: string): Promise<SubscriptionView[]> {
  const rows = await many<{ id: string; plan_id: string; tier: number; current_start: number; current_end: number }>(
    ctx.db.get("commerce"),
    `SELECT s.id, s.plan_id, p.tier, s.current_start, s.current_end FROM subscriptions s JOIN plans p ON p.id = s.plan_id
     WHERE s.account_id = ? AND s.status = 'active' AND s.current_end > ? ORDER BY s.current_start`,
    accountId, ctx.now,
  );
  return rows.map((r) => ({ id: r.id, planId: r.plan_id, tier: r.tier, start: r.current_start, end: r.current_end }));
}

// ---------- Admin ----------

/** Newest first; cursor = the last order id seen. */
export async function adminOrders(ctx: Ctx, f: { accountId?: string; before?: string }, limit: number): Promise<Array<Omit<AdminOrderView, "username">>> {
  const where = [f.accountId ? "account_id = ?" : null, f.before ? "id < ?" : null].filter(Boolean).join(" AND ");
  const params = [f.accountId, f.before].filter((x): x is string => !!x);
  const rows = await many<OrderRow>(ctx.db.get("commerce"), `SELECT * FROM orders ${where ? `WHERE ${where}` : ""} ORDER BY id DESC LIMIT ?`, ...params, limit);
  return rows.map((o) => ({
    id: o.id,
    kind: o.kind,
    sku: o.sku,
    quantity: o.quantity,
    amountMinor: o.amount_minor,
    currency: o.currency,
    status: o.status,
    createdAt: o.created_at,
    paidAt: o.paid_at,
    accountId: o.account_id,
    provider: o.provider,
  }));
}

/** Every plan, inactive ones included. Primary, so an edit shows up on the next read. */
export async function adminPlans(ctx: Ctx): Promise<AdminPlanView[]> {
  const rows = await many<{ id: string; tier: number; period: "month" | "year"; period_days: number; price_minor: number; currency: string; active: number }>(
    ctx.db.primary("commerce"),
    "SELECT id, tier, period, period_days, price_minor, currency, active FROM plans ORDER BY tier, period_days",
  );
  return rows.map((p) => ({ id: p.id, tier: p.tier, period: p.period, periodDays: p.period_days, priceMinor: p.price_minor, currency: p.currency, active: !!p.active }));
}

export async function savePlan(ctx: Ctx, id: string, plan: PlanInput): Promise<void> {
  await run(
    ctx.db.primary("commerce"),
    `INSERT INTO plans (id, tier, period, period_days, price_minor, currency, active) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET tier = excluded.tier, period = excluded.period, period_days = excluded.period_days, price_minor = excluded.price_minor, currency = excluded.currency, active = excluded.active`,
    id, plan.tier, plan.period, plan.periodDays, plan.priceMinor, plan.currency, plan.active ? 1 : 0,
  );
}
