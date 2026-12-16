/**
 * Orders paid through the local payment provider: points top-ups and membership periods.
 * Prices are resolved on the server; the client only names a SKU. Fulfillment runs from the
 * provider webhook and is idempotent at every step, so the provider may redeliver freely.
 */
import type { AdminOrderView, AdminPlanView, Catalog, CheckoutView, OrderItem, OrderView, Page, Plan, PlanInput, PointsPack, SubscriptionView } from "@app/contracts";
import { AppError, csvLine, idFloor, newId, type OrderPaymentEvent, type PaymentEvent } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import type { TierEntitlements } from "../config/index.ts";
import * as characters from "../characters/index.ts";
import type { Ctx } from "../context.ts";
import * as moderation from "../moderation/index.ts";
import { recoverSpent, restoreClawbacks } from "./earnings.ts";
import { credit } from "./index.ts";
import { applyInvoice, applySubscription, checkoutFailed, membershipInsert, prepareCheckout, stopMembership } from "./memberships.ts";

const DAY_MS = 86_400_000;
const GRANT_EVERY_MS = 30 * DAY_MS;

interface OrderRow { id: string; account_id: string; kind: OrderView["kind"]; sku: string; quantity: number; amount_minor: number; currency: string; status: OrderView["status"]; provider: string; provider_ref: string | null; membership_id: string | null; created_at: number; paid_at: number | null }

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
export type Describe = (o: { kind: "points"; points: number } | { kind: "subscription"; tier: number; period: Plan["period"] } | { kind: "character_slot" }) => string;

/**
 * Records a pending order, then asks the provider for a hosted checkout. A plan starts an auto-renewing membership
 * (memberships.ts); its invoices fulfil the order and the renewals.
 */
export async function createOrder(ctx: Ctx, accountId: string, item: OrderItem, opts: { returnUrl: (orderId: string) => string; describe: Describe }): Promise<CheckoutView> {
  const { packs, plans } = await catalog(ctx);
  let sku: string, quantity: number, amountMinor: number, currency: string, description: string;
  let subscription: Awaited<ReturnType<typeof prepareCheckout>> | undefined;
  if (item.kind === "points") {
    const pack = packs.find((p) => p.sku === item.sku);
    if (!pack) throw new AppError("not_found");
    [sku, quantity, amountMinor, currency] = [pack.sku, pack.points, pack.priceMinor, pack.currency.toUpperCase()];
    description = opts.describe({ kind: "points", points: pack.points });
  } else if (item.kind === "character_slot") {
    // A permanent slot paid once; quantity (days) 0 = no end
    const price = await characters.slotPrice(ctx);
    [sku, quantity, amountMinor, currency] = [characters.PERMANENT_SKU, 0, price.priceMinor, price.currency];
    description = opts.describe({ kind: "character_slot" });
  } else {
    const plan = plans.find((p) => p.id === item.planId);
    if (!plan) throw new AppError("not_found");
    [sku, quantity, amountMinor, currency] = [plan.id, plan.periodDays, plan.priceMinor, plan.currency.toUpperCase()];
    description = opts.describe({ kind: "subscription", tier: plan.tier, period: plan.period });
    subscription = await prepareCheckout(ctx, accountId, plan);
  }

  const orderId = newId(ctx.now);
  const db = ctx.db.primary("commerce");
  await batch(db, [
    stmt(
      db,
      "INSERT INTO orders (id, account_id, kind, sku, quantity, amount_minor, currency, status, provider, membership_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
      orderId, accountId, item.kind, sku, quantity, amountMinor, currency, ctx.payments.id, subscription ? orderId : null, ctx.now,
    ),
    ...(subscription ? [membershipInsert(ctx, orderId, accountId, sku)] : []),
  ]);
  const { redirectUrl, providerRef } = await ctx.payments.createCheckout({
    orderId,
    amountMinor,
    currency,
    description,
    returnUrl: opts.returnUrl(orderId),
    subscription: subscription ? { interval: subscription.interval, meta: { orderId, planId: sku }, trialEnd: subscription.trialEnd } : undefined,
  });
  await run(db, "UPDATE orders SET provider_ref = ? WHERE id = ?", providerRef, orderId);
  return { orderId, redirectUrl };
}

export async function getOrder(ctx: Ctx, accountId: string, orderId: string): Promise<OrderView> {
  const o = await one<OrderRow>(ctx.db.primary("commerce"), "SELECT * FROM orders WHERE id = ? AND account_id = ?", orderId, accountId);
  if (!o) throw new AppError("not_found");
  return { id: o.id, kind: o.kind, sku: o.sku, quantity: o.quantity, amountMinor: o.amount_minor, currency: o.currency, status: o.status, createdAt: o.created_at, paidAt: o.paid_at };
}

/** Billing records: the account's orders that were charged (paid, refunded or disputed), newest first */
export async function ordersOf(ctx: Ctx, accountId: string, before: string | undefined, limit: number): Promise<Page<OrderView>> {
  const rows = await many<OrderRow>(
    ctx.db.get("commerce"),
    `SELECT * FROM orders INDEXED BY orders_account WHERE account_id = ?1 ${before ? "AND id < ?3" : ""} AND status IN ('paid', 'refunded', 'disputed') ORDER BY id DESC LIMIT ?2`,
    ...(before ? [accountId, limit, before] : [accountId, limit]),
  );
  const items = rows.map((o): OrderView => ({ id: o.id, kind: o.kind, sku: o.sku, quantity: o.quantity, amountMinor: o.amount_minor, currency: o.currency, status: o.status, createdAt: o.created_at, paidAt: o.paid_at }));
  return { items, next: rows.length === limit ? rows.at(-1)!.id : null };
}

/** Points granted by membership (and the free tier's monthly grant) since a time */
export async function grantedSince(ctx: Ctx, accountId: string, from: number): Promise<number> {
  const r = await one<{ n: number | null }>(ctx.db.get("commerce"), "SELECT SUM(delta) AS n FROM points_ledger INDEXED BY points_ledger_account WHERE account_id = ? AND id >= ? AND reason = 'subscription_grant'", accountId, idFloor(from));
  return r?.n ?? 0;
}

/** Webhook entry point. Events are recorded only after they are fully applied, so a failure is retried by the provider. */
export async function applyPaymentEvent(ctx: Ctx, provider: string, evt: PaymentEvent): Promise<void> {
  const db = ctx.db.primary("commerce");
  if (await one(db, "SELECT 1 FROM payment_events WHERE provider = ? AND event_id = ?", provider, evt.eventId)) return;
  let orderId: string | null = null;
  if (evt.kind === "invoice") orderId = await applyInvoice(ctx, provider, evt);
  else if (evt.kind === "subscription") await applySubscription(ctx, provider, evt);
  else orderId = await applyOrderEvent(ctx, provider, evt);
  await run(db, "INSERT OR IGNORE INTO payment_events (provider, event_id, order_id, received_at) VALUES (?, ?, ?, ?)", provider, evt.eventId, orderId, ctx.now);
}

/**
 * A full refund and a card dispute both take back what the order bought (revoke). A dispute the payer won also
 * restricts the payer's account; one we won puts the taken points back (restoreDisputed).
 */
async function applyOrderEvent(ctx: Ctx, provider: string, evt: OrderPaymentEvent): Promise<string | null> {
  const db = ctx.db.primary("commerce");
  // A charge of a subscription invoice names the invoice (the order's provider_ref) instead of the order
  const order = evt.orderId
    ? await one<OrderRow>(db, "SELECT * FROM orders WHERE id = ?", evt.orderId)
    : evt.invoiceRef ? await one<OrderRow>(db, "SELECT * FROM orders WHERE provider_ref = ? AND provider = ?", evt.invoiceRef, provider) : null;
  if (!order || order.provider !== provider) {
    ctx.log.warn("payment.unknown_order", { provider, orderId: evt.orderId, invoiceRef: evt.invoiceRef });
    return null;
  }
  await applyToOrder(ctx, order, evt);
  return order.id;
}

async function applyToOrder(ctx: Ctx, order: OrderRow, evt: OrderPaymentEvent): Promise<void> {
  const db = ctx.db.primary("commerce");
  if (evt.status === "paid") {
    // A membership checkout is fulfilled by its first invoice
    if (order.membership_id || order.status === "paid" || order.status === "refunded") return;
    if (evt.amountMinor !== order.amount_minor || evt.currency.toUpperCase() !== order.currency.toUpperCase()) {
      ctx.log.error("payment.amount_mismatch", { orderId: order.id, expected: order.amount_minor, got: evt.amountMinor, currency: evt.currency });
      return;
    }
    await fulfill(ctx, order);
    // A failed attempt can still be followed by a successful one on the same checkout
    await run(db, "UPDATE orders SET status = 'paid', paid_at = ? WHERE id = ? AND status IN ('pending', 'failed')", ctx.now, order.id);
  } else if (evt.status === "failed") {
    await run(db, "UPDATE orders SET status = 'failed' WHERE id = ? AND status = 'pending'", order.id);
    if (order.membership_id === order.id) await checkoutFailed(ctx, order.id);
  } else if (evt.status === "refunded") {
    if (order.status !== "paid") return;
    await revoke(ctx, order, "refund");
    await run(db, "UPDATE orders SET status = 'refunded' WHERE id = ? AND status = 'paid'", order.id);
  } else if (evt.status === "dispute_won") {
    if (order.status === "disputed") await restoreDisputed(ctx, order);
  } else {
    // The close of a dispute may be the first event we see of it
    if (order.status === "paid") {
      await revoke(ctx, order, "dispute");
      await run(db, "UPDATE orders SET status = 'disputed' WHERE id = ? AND status = 'paid'", order.id);
      // A disputed membership charge stops the renewals; the card is not charged again
      if (order.membership_id) await stopMembership(ctx, order.membership_id);
    }
    if (evt.status === "dispute_lost") await moderation.penalize(ctx, null, order.account_id, { kind: "restrict", reason: "chargeback", note: order.id });
  }
}

/**
 * Admin refund: checks the order can be refunded, then hands the provider call to the order.refund job.
 * Refunding an already refunded order is a no-op, so the admin action can be retried. A charge of an auto-renewing
 * membership also stops its renewals first (the staff stop, stopMembership); returns that membership's id for the audit.
 */
export async function requestRefund(ctx: Ctx, orderId: string): Promise<{ stoppedMembership: string | null }> {
  const db = ctx.db.primary("commerce");
  const order = await one<OrderRow>(db, "SELECT * FROM orders WHERE id = ?", orderId);
  if (!order) throw new AppError("not_found");
  if (order.status === "refunded") return { stoppedMembership: null };
  if (order.status !== "paid" || order.provider !== ctx.payments.id || !order.provider_ref) throw new AppError("conflict");
  const renewing = order.membership_id
    ? await one(db, "SELECT 1 AS x FROM memberships WHERE id = ? AND status <> 'canceled'", order.membership_id)
    : null;
  if (renewing) await stopMembership(ctx, order.membership_id!);
  await ctx.jobs.dispatch({ type: "order.refund", orderId });
  return { stoppedMembership: renewing ? order.membership_id : null };
}

/**
 * order.refund job. The provider refunds the full amount with orderId as idempotency key, so a retried job never
 * refunds twice. Revocation runs through applyPaymentEvent: from the webhook (Stripe) or from the event the
 * provider returns when it settles at once (sandbox).
 */
export async function processRefund(ctx: Ctx, orderId: string): Promise<void> {
  const order = await one<OrderRow>(ctx.db.primary("commerce"), "SELECT * FROM orders WHERE id = ?", orderId);
  if (!order || order.status !== "paid" || !order.provider_ref) return;
  if (order.provider !== ctx.payments.id) {
    ctx.log.error("refund.provider_mismatch", { orderId, provider: order.provider });
    return;
  }
  const evt = await ctx.payments.refund({ orderId, providerRef: order.provider_ref, amountMinor: order.amount_minor, currency: order.currency });
  if (evt) await applyPaymentEvent(ctx, ctx.payments.id, evt);
}

async function fulfill(ctx: Ctx, order: OrderRow): Promise<void> {
  if (order.kind === "points") {
    await credit(ctx, order.account_id, order.quantity, "topup", { type: "order", id: order.id }, `order:${order.id}`);
    return;
  }
  if (order.kind === "character_slot") {
    await characters.addPaidPeriod(ctx, order.account_id, order.id, order.sku);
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
  // The inviter's reward for a first subscription (referrals module); idempotent, so redelivery is harmless
  await ctx.jobs.dispatch({ type: "referral.subscribed", accountId: order.account_id });
}

/**
 * Refund or dispute: take back what is left of a top-up or end the period now. Periods queued after a revoked one move
 * up by the time it no longer covers, so membership has no gap. Points of the order the payer already spent are taken
 * back from the payees they went to (recoverSpent): for a top-up whatever its unspent part does not cover, for a period
 * the part of its grants already used.
 */
async function revoke(ctx: Ctx, order: OrderRow, source: "refund" | "dispute"): Promise<void> {
  const db = ctx.db.primary("commerce");
  if (order.kind === "character_slot") {
    await characters.revokePaidPeriod(ctx, order.account_id, order.id, order.sku);
    return;
  }
  if (order.kind === "subscription") {
    const sub = await one<{ current_start: number; current_end: number }>(db, "SELECT current_start, current_end FROM subscriptions WHERE id = ? AND status = 'active'", order.id);
    if (sub) {
      const removed = Math.max(0, sub.current_end - Math.max(ctx.now, sub.current_start));
      await batch(db, [
        stmt(db, "UPDATE subscriptions SET status = 'canceled', current_end = MIN(current_end, ?) WHERE id = ?", ctx.now, order.id),
        stmt(
          db,
          "UPDATE subscriptions SET current_start = current_start - ?1, current_end = current_end - ?1 WHERE account_id = ?2 AND status = 'active' AND id <> ?3 AND current_start >= ?4",
          removed, order.account_id, order.id, sub.current_end,
        ),
        // The period's grant window ends with it
        stmt(db, "UPDATE point_grants SET expires_at = MIN(expires_at, ?) WHERE account_id = ? AND subscription_id = ? AND remaining > 0", ctx.now, order.account_id, order.id),
      ]);
      await expireGrants(ctx, order.account_id);
      await syncTier(ctx, order.account_id);
    }
    // Spent grant points: the expired remainder was taken by expireGrants (grant_expired rows), the rest was used
    const used = await one<{ n: number | null }>(db, "SELECT SUM(points) - SUM(COALESCE((SELECT -delta FROM points_ledger WHERE idem_key = 'grant_expired:' || point_grants.id), 0)) - SUM(remaining) AS n FROM point_grants WHERE subscription_id = ?", order.id);
    await recoverSpent(ctx, order, Math.max(0, used?.n ?? 0), source);
    return;
  }
  const key = `refund:${order.id}`;
  // Only bought points can be taken back; the granted part of the balance belongs to the membership
  await batch(db, [
    stmt(
      db,
      `INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at)
       SELECT ?1, account_id, -MAX(0, MIN(balance - (SELECT COALESCE(SUM(remaining), 0) FROM point_grants WHERE account_id = ?6), ?2)), 'balance', 'refund', 'order', ?3, ?4, ?5
       FROM points_balance WHERE account_id = ?6`,
      newId(ctx.now), order.quantity, order.id, key, ctx.now, order.account_id,
    ),
    stmt(db, "UPDATE points_balance SET balance = balance + (SELECT delta FROM points_ledger WHERE idem_key = ?), updated_at = ? WHERE account_id = ? AND changes() = 1", key, ctx.now, order.account_id),
  ]).catch((e: unknown) => {
    if (!String(e).includes("idem_key")) throw e; // already taken back
  });
  const taken = await one<{ delta: number }>(db, "SELECT delta FROM points_ledger WHERE idem_key = ?", key);
  await recoverSpent(ctx, order, order.quantity + (taken?.delta ?? 0), source);
}

/**
 * A dispute closed in our favour: the payer gets back the bought points revoke took, the payees the earnings it
 * clawed back, and the order is paid again, so a later refund revokes it afresh. A permanent Character slot comes back;
 * a membership period or a 30-day slot that revoke ended is not (staff grant a complimentary period). Safe to rerun: each step renames
 * the idempotency key of the entry it reverses, so nothing is left to reverse the second time.
 */
async function restoreDisputed(ctx: Ctx, order: OrderRow): Promise<void> {
  const db = ctx.db.primary("commerce");
  const key = `refund:${order.id}`;
  await batch(db, [
    stmt(
      db,
      `INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at)
       SELECT ?1, account_id, -delta, 'balance', 'refund', 'order', ?2, 'dispute-won:' || id, ?3 FROM points_ledger WHERE idem_key = ?4 AND delta < 0`,
      newId(ctx.now), order.id, ctx.now, key,
    ),
    stmt(db, "UPDATE points_balance SET balance = balance - (SELECT delta FROM points_ledger WHERE idem_key = ?1), updated_at = ?2 WHERE account_id = ?3 AND changes() = 1", key, ctx.now, order.account_id),
    stmt(db, "UPDATE points_ledger SET idem_key = idem_key || ':' || id WHERE idem_key = ?", key),
  ]);
  await restoreClawbacks(ctx, order.id);
  if (order.kind === "character_slot") await characters.restorePaidSlot(ctx, order.account_id, order.id, order.sku);
  await run(db, "UPDATE orders SET status = 'paid' WHERE id = ? AND status = 'disputed'", order.id);
  await moderation.liftChargeback(ctx, order.account_id, order.id);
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
  const changed = await run(
    ctx.db.primary("core"),
    `UPDATE accounts SET tier = ?1, verified = CASE WHEN verified = 'gold' THEN 'gold' ELSE ?2 END, updated_at = ?3
     WHERE id = ?4 AND (tier <> ?1 OR (verified IS NOT 'gold' AND verified IS NOT ?2))`,
    tier, blue, ctx.now, accountId,
  );
  // The tier's included Character slots changed with it
  if (changed.meta.changes) await characters.syncSlots(ctx, accountId);
  return tier;
}

/**
 * Monthly points for running periods: yearly plans get one grant per 30 days.
 *
 * The spec makes granted points "valid for that month only". Grants follow the subscription's 30-day windows, not
 * calendar months, so "that month" is the window the grant was issued for: grant n expires at
 * current_start + (n + 1) * 30 days, and the period's last grant at current_end, so the days left over after the
 * last full window (5 in a 365-day year) are still covered.
 */
export async function grantDue(ctx: Ctx, ids: string[] | null): Promise<void> {
  const db = ctx.db.primary("commerce");
  // The last condition caps a period at one grant per full 30 days; CAST because bound numbers may arrive as REAL.
  const due = await many<{ id: string; account_id: string; tier: number; grants: number; current_start: number; current_end: number }>(
    db,
    `SELECT s.id, s.account_id, p.tier, s.grants, s.current_start, s.current_end FROM subscriptions s JOIN plans p ON p.id = s.plan_id
     WHERE s.status = 'active' AND s.current_start <= ?1 AND s.current_end > ?1 AND s.current_start + s.grants * ?2 <= ?1
       AND s.grants < MAX(1, CAST((s.current_end - s.current_start) / ?2 AS INTEGER))
     ${ids ? `AND s.id IN (${ids.map(() => "?").join(", ")})` : ""} LIMIT 500`,
    ctx.now, GRANT_EVERY_MS, ...(ids ?? []),
  );
  if (!due.length) return;
  const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
  for (const s of due) {
    const points = tiers[String(s.tier)]?.monthlyPoints ?? 0;
    const windows = Math.max(1, Math.floor((s.current_end - s.current_start) / GRANT_EVERY_MS));
    const expiresAt = s.grants + 1 >= windows ? s.current_end : s.current_start + (s.grants + 1) * GRANT_EVERY_MS;
    if (points > 0) await grant(ctx, s.account_id, { id: `${s.id}:${s.grants}`, subscriptionId: s.id, idemKey: `grant:${s.id}:${s.grants}`, refType: "subscription" }, points, expiresAt);
    await run(db, "UPDATE subscriptions SET grants = grants + 1 WHERE id = ? AND grants = ?", s.id, s.grants);
  }
}

interface GrantRef { id: string; subscriptionId: string; idemKey: string; refType: "subscription" | "free" }

/** Credits a grant and records it for spend order and expiry, in one transaction */
async function grant(ctx: Ctx, accountId: string, ref: GrantRef, points: number, expiresAt: number): Promise<void> {
  const db = ctx.db.primary("commerce");
  await batch(db, [
    stmt(
      db,
      "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) VALUES (?, ?, ?, 'balance', 'subscription_grant', ?, ?, ?, ?)",
      newId(ctx.now), accountId, points, ref.refType, ref.subscriptionId, ref.idemKey, ctx.now,
    ),
    stmt(
      db,
      `INSERT INTO points_balance (account_id, balance, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET balance = balance + excluded.balance, updated_at = excluded.updated_at`,
      accountId, points, ctx.now,
    ),
    stmt(
      db,
      "INSERT INTO point_grants (id, account_id, subscription_id, points, remaining, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ref.id, accountId, ref.subscriptionId, points, points, expiresAt, ctx.now,
    ),
  ]).catch((e: unknown) => {
    if (!String(e).includes("UNIQUE")) throw e; // retried: already granted
  });
}

/** Marks free-tier grants in point_grants.subscription_id; never a real subscription id. */
export const FREE_GRANT = "free";

/**
 * Monthly points of the free tier (tiers["0"].monthlyPoints), valid for the calendar month (UTC) they are granted in.
 *
 * Granted lazily, when the account signs in or reads its balance, not by a cron: most free accounts are
 * inactive in any given month, and a cron would have to visit every one of them to grant points nobody spends,
 * then visit them again to expire those points. Here an inactive account costs nothing, and an active one costs
 * one primary-key read per call (a write once a month). Accounts with a running paid period get their tier's
 * grant from grantDue instead. Idempotent: the grant id and ledger key carry the month.
 */
export async function grantFreeMonthly(ctx: Ctx, accountId: string): Promise<void> {
  const d = new Date(ctx.now);
  const month = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  const id = `${FREE_GRANT}:${accountId}:${month}`;
  const read = ctx.db.get("commerce");
  if (await one(read, "SELECT 1 AS x FROM point_grants WHERE id = ?", id)) return;
  const paid = await one(
    read,
    "SELECT 1 AS x FROM subscriptions WHERE account_id = ?1 AND status = 'active' AND current_start <= ?2 AND current_end > ?2",
    accountId, ctx.now,
  );
  if (paid) return;
  const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
  const points = tiers["0"]?.monthlyPoints ?? 0;
  if (points <= 0) return;
  const monthEnd = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  await grant(ctx, accountId, { id, subscriptionId: FREE_GRANT, idemKey: `freegrant:${accountId}:${month}`, refType: "free" }, points, monthEnd);
}

/**
 * Takes back what is left of grants whose window has ended. Each grant is one ledger row, one balance update and
 * the grant zeroed, in the same transaction; the debit is capped by the balance so it can never fail the CHECK.
 */
export async function expireGrants(ctx: Ctx, accountId?: string): Promise<number> {
  const db = ctx.db.primary("commerce");
  const due = await many<{ id: string; account_id: string }>(
    db,
    `SELECT id, account_id FROM point_grants WHERE expires_at <= ? AND remaining > 0 ${accountId ? "AND account_id = ?" : ""} ORDER BY expires_at LIMIT 500`,
    ...(accountId ? [ctx.now, accountId] : [ctx.now]),
  );
  for (let i = 0; i < due.length; i += 50) {
    await batch(
      db,
      due.slice(i, i + 50).flatMap((g) => {
        const key = `grant_expired:${g.id}`;
        return [
          stmt(
            db,
            `INSERT OR IGNORE INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at)
             SELECT ?, g.account_id, -MIN(g.remaining, b.balance), 'balance', 'grant_expired', 'grant', g.id, ?, ?
             FROM point_grants g JOIN points_balance b ON b.account_id = g.account_id WHERE g.id = ? AND g.remaining > 0`,
            newId(ctx.now), key, ctx.now, g.id,
          ),
          stmt(db, "UPDATE points_balance SET balance = balance + (SELECT delta FROM points_ledger WHERE idem_key = ?), updated_at = ? WHERE account_id = ? AND changes() = 1", key, ctx.now, g.account_id),
          stmt(db, "UPDATE point_grants SET remaining = 0 WHERE id = ?", g.id),
        ];
      }),
    );
  }
  return due.length;
}

/** Cron: expire finished periods and granted points, refresh cached tiers, issue monthly grants */
export async function subscriptionTick(ctx: Ctx): Promise<void> {
  await expireGrants(ctx);
  const expired = await many<{ account_id: string }>(
    ctx.db.primary("commerce"),
    "UPDATE subscriptions SET status = 'expired' WHERE status IN ('active', 'past_due') AND current_end <= ? RETURNING account_id",
    ctx.now,
  );
  for (const id of new Set(expired.map((r) => r.account_id))) await syncTier(ctx, id);
  await grantDue(ctx, null);
  await remindExpiring(ctx);
}

const REMIND_BEFORE_MS = 3 * 86_400_000;

/**
 * Board Notifications: a period that ends within three days with nothing queued after it gets one
 * `membership_expiring` notice, unless a membership renews it (one set to cancel at its end does not).
 */
async function remindExpiring(ctx: Ctx): Promise<void> {
  const due = await many<{ id: string; account_id: string }>(
    ctx.db.primary("commerce"),
    `UPDATE subscriptions SET reminded = 1
      WHERE status = 'active' AND reminded = 0 AND current_end > ?1 AND current_end <= ?2
        AND NOT EXISTS (SELECT 1 FROM subscriptions n WHERE n.account_id = subscriptions.account_id AND n.status = 'active' AND n.current_start >= subscriptions.current_end)
        AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.account_id = subscriptions.account_id AND m.status = 'active' AND m.cancel_at_end = 0)
      RETURNING id, account_id`,
    ctx.now,
    ctx.now + REMIND_BEFORE_MS,
  );
  if (due.length) await ctx.jobs.dispatchMany(due.map((s) => ({ type: "notify" as const, accountId: s.account_id, kind: "membership_expiring", actorId: "", subjectId: s.id })));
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
export async function adminOrders(ctx: Ctx, f: { accountId?: string; kind?: string; status?: string; before?: string }, limit: number): Promise<Array<Omit<AdminOrderView, "username">>> {
  const conds: Array<[string, string | undefined]> = [["o.account_id = ?", f.accountId], ["o.kind = ?", f.kind], ["o.status = ?", f.status], ["o.id < ?", f.before]];
  const where = conds.filter(([, x]) => x).map(([c]) => c).join(" AND ");
  const params = conds.flatMap(([, x]) => (x ? [x] : []));
  const rows = await many<OrderRow & { renews: number }>(
    ctx.db.get("commerce"),
    `SELECT o.*, COALESCE(m.status <> 'canceled', 0) AS renews FROM orders o LEFT JOIN memberships m ON m.id = o.membership_id
      ${where ? `WHERE ${where}` : ""} ORDER BY o.id DESC LIMIT ?`,
    ...params,
    limit,
  );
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
    renews: !!o.renews,
  }));
}

/** CSV of the filtered order list, newest first, at most `max` rows */
export async function* ordersCsv(ctx: Ctx, f: { accountId?: string; kind?: string; status?: string }, max: number): AsyncGenerator<string> {
  yield csvLine(["id", "account_id", "kind", "sku", "quantity", "amount_minor", "currency", "status", "provider", "created_at", "paid_at"]);
  let before: string | undefined;
  for (let n = 0; n < max; ) {
    const rows = await adminOrders(ctx, { ...f, before }, 500);
    yield rows.map((o) => csvLine([o.id, o.accountId, o.kind, o.sku, o.quantity, o.amountMinor, o.currency, o.status, o.provider, new Date(o.createdAt).toISOString(), o.paidAt ? new Date(o.paidAt).toISOString() : ""])).join("");
    n += rows.length;
    if (rows.length < 500) return;
    before = rows[rows.length - 1]!.id;
  }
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
