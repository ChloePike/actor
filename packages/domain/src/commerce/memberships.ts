/**
 * Auto-renewing memberships: a provider subscription per membership (memberships table, id = the checkout order).
 * Every paid invoice becomes an order and a period in `subscriptions`, so tiers (syncTier), monthly grants, refunds,
 * disputes and clawbacks work per period exactly as for prepaid periods. Provider events may arrive late, twice or out
 * of order: invoices are applied once per invoice (orders.provider_ref), status changes only from newer events.
 */
import type { Plan, MembershipView } from "@app/contracts";
import { AppError, newId, type BillingInterval, type InvoiceEvent, type PaymentEvent, type SubscriptionChange, type SubscriptionEvent } from "@app/core";
import { many, one, run, stmt, type Db } from "@app/db";
import type { Ctx } from "../context.ts";
import { applyPaymentEvent, grantDue, syncTier, type Describe } from "./orders.ts";

const DAY_MS = 86_400_000;
/**
 * A billed period lasts this long past the provider's renewal date, so the tier does not drop in the hour between the
 * period end and the renewal charge. An unpaid renewal therefore lapses a day after the period end.
 */
export const RENEWAL_GRACE_MS = DAY_MS;
/** Stripe Checkout refuses a trial ending sooner than 48 hours from now */
const MIN_TRIAL_MS = 2 * DAY_MS + 3_600_000;

interface MembershipRow {
  id: string;
  account_id: string;
  plan_id: string;
  next_plan_id: string | null;
  status: "incomplete" | "active" | "past_due" | "canceled";
  cancel_at_end: number;
  current_end: number;
  provider: string;
  provider_ref: string | null;
  customer_ref: string | null;
  card_last4: string | null;
  synced_at: number;
}
interface PlanRow { id: string; tier: number; period: Plan["period"]; period_days: number; price_minor: number; currency: string; active: number }

const planOf = (db: Db, id: string) => one<PlanRow>(db, "SELECT id, tier, period, period_days, price_minor, currency, active FROM plans WHERE id = ?", id);

/** The membership that renews or is still paid for: active or past due, its period (with the grace) not over */
async function live(ctx: Ctx, accountId: string, db: Db = ctx.db.primary("commerce")): Promise<MembershipRow | null> {
  return one<MembershipRow>(
    db,
    "SELECT * FROM memberships WHERE account_id = ? AND status IN ('active', 'past_due') AND current_end + ? > ? ORDER BY id DESC LIMIT 1",
    accountId, RENEWAL_GRACE_MS, ctx.now,
  );
}

async function find(ctx: Ctx, provider: string, ref: string, orderId: string | undefined): Promise<MembershipRow | null> {
  const db = ctx.db.primary("commerce");
  const m = (await one<MembershipRow>(db, "SELECT * FROM memberships WHERE provider = ? AND provider_ref = ?", provider, ref))
    ?? (orderId ? await one<MembershipRow>(db, "SELECT * FROM memberships WHERE id = ? AND provider = ?", orderId, provider) : null);
  if (!m) ctx.log.warn("membership.unknown", { provider, ref, orderId });
  return m;
}

/**
 * Before a plan checkout: refuses when a membership already renews (the plan is changed instead), stops memberships
 * whose paid time ran out without a renewal, and defers the first charge to the end of a running prepaid or
 * complimentary period of the same or a higher tier, so those stay valid until they end.
 */
export async function prepareCheckout(ctx: Ctx, accountId: string, plan: Plan): Promise<{ interval: BillingInterval; trialEnd?: number }> {
  const db = ctx.db.primary("commerce");
  if (await live(ctx, accountId)) throw new AppError("membership_active");
  const stale = await many<MembershipRow>(db, "SELECT * FROM memberships WHERE account_id = ? AND status IN ('active', 'past_due')", accountId);
  for (const m of stale) await stop(ctx, m);
  const trial = await trialEnd(ctx, accountId, plan.tier);
  return { interval: plan.period, ...(trial ? { trialEnd: trial } : {}) };
}

async function trialEnd(ctx: Ctx, accountId: string, tier: number): Promise<number | undefined> {
  const covered = await one<{ end: number | null }>(
    ctx.db.primary("commerce"),
    `SELECT MAX(s.current_end) AS end FROM subscriptions s JOIN plans p ON p.id = s.plan_id
     WHERE s.account_id = ? AND s.status = 'active' AND s.current_end > ? AND p.tier >= ?`,
    accountId, ctx.now, tier,
  );
  const end = covered?.end ?? 0;
  return end > ctx.now + MIN_TRIAL_MS ? end : undefined;
}

/** The membership row of a checkout, written with its order */
export function membershipInsert(ctx: Ctx, orderId: string, accountId: string, planId: string): D1PreparedStatement {
  const db = ctx.db.primary("commerce");
  return stmt(
    db,
    "INSERT INTO memberships (id, account_id, plan_id, status, provider, created_at, updated_at) VALUES (?, ?, ?, 'incomplete', ?, ?, ?)",
    orderId, accountId, planId, ctx.payments.id, ctx.now, ctx.now,
  );
}

/** A checkout that failed or expired leaves no membership behind */
export async function checkoutFailed(ctx: Ctx, orderId: string): Promise<void> {
  await run(ctx.db.primary("commerce"), "UPDATE memberships SET status = 'canceled', updated_at = ? WHERE id = ? AND status = 'incomplete'", ctx.now, orderId);
}

/**
 * A paid invoice adds a period: the first one fulfils the checkout order, renewals and plan changes get an order of
 * their own (one per invoice). A trial's free first invoice only starts the membership. A failed charge marks it past
 * due and tells the account; the paid time is not shortened. Returns the order the invoice was applied to.
 */
export async function applyInvoice(ctx: Ctx, provider: string, evt: InvoiceEvent): Promise<string | null> {
  const db = ctx.db.primary("commerce");
  const m = await find(ctx, provider, evt.subscriptionRef, evt.meta.orderId);
  if (!m) return null;
  const newer = evt.at >= m.synced_at;
  if (evt.status === "failed") {
    await run(
      db,
      `UPDATE memberships SET provider_ref = ?, customer_ref = COALESCE(customer_ref, ?),
         status = CASE WHEN ? AND status <> 'canceled' THEN 'past_due' ELSE status END, synced_at = MAX(synced_at, ?), updated_at = ? WHERE id = ?`,
      evt.subscriptionRef, evt.customerRef, newer ? 1 : 0, evt.at, ctx.now, m.id,
    );
    // A first charge that fails is shown by the checkout itself
    if (evt.reason !== "create") await ctx.jobs.dispatch({ type: "notify", accountId: m.account_id, kind: "membership_payment_failed", actorId: "", subjectId: m.id });
    return null;
  }

  // A downgrade starts with the first renewal after it was asked for
  const planId = evt.reason === "cycle" && m.next_plan_id ? m.next_plan_id : evt.meta.planId ?? m.plan_id;
  const plan = await planOf(db, planId);
  if (!plan) {
    ctx.log.error("membership.unknown_plan", { membership: m.id, planId });
    return null;
  }
  const trial = evt.reason === "create" && evt.amountMinor === 0;
  const days = trial ? 0 : Math.max(1, Math.round((evt.periodEnd - evt.periodStart) / DAY_MS));
  let orderId = m.id;
  if (evt.reason === "create") {
    await run(
      db,
      "UPDATE orders SET status = 'paid', paid_at = ?, provider_ref = ?, amount_minor = ?, currency = ?, quantity = ? WHERE id = ? AND status IN ('pending', 'failed')",
      ctx.now, evt.invoiceRef, evt.amountMinor, evt.currency, days, m.id,
    );
  } else {
    await run(
      db,
      `INSERT INTO orders (id, account_id, kind, sku, quantity, amount_minor, currency, status, provider, provider_ref, membership_id, created_at, paid_at)
       SELECT ?1, ?2, 'subscription', ?3, ?4, ?5, ?6, 'paid', ?7, ?8, ?9, ?10, ?10
       WHERE NOT EXISTS (SELECT 1 FROM orders WHERE provider_ref = ?8 AND provider = ?7)`,
      newId(ctx.now), m.account_id, plan.id, days, evt.amountMinor, evt.currency, provider, evt.invoiceRef, m.id, ctx.now,
    );
    orderId = (await one<{ id: string }>(db, "SELECT id FROM orders WHERE provider_ref = ? AND provider = ?", evt.invoiceRef, provider))!.id;
  }
  await run(
    db,
    `UPDATE memberships SET provider_ref = ?1, customer_ref = COALESCE(customer_ref, ?2), card_last4 = COALESCE(?3, card_last4),
       status = CASE WHEN ?4 AND status <> 'canceled' THEN 'active' ELSE status END,
       current_end = MAX(current_end, ?5), plan_id = ?6, next_plan_id = CASE WHEN next_plan_id = ?6 THEN NULL ELSE next_plan_id END,
       synced_at = MAX(synced_at, ?7), updated_at = ?8
     WHERE id = ?9`,
    evt.subscriptionRef, evt.customerRef, evt.cardLast4 ?? null, newer ? 1 : 0, evt.periodEnd, plan.id, evt.at, ctx.now, m.id,
  );
  if (trial) return orderId;
  // Period id = order id, so a redelivered invoice adds nothing and a refund of the order ends exactly this period
  await run(
    db,
    `INSERT OR IGNORE INTO subscriptions (id, account_id, plan_id, status, current_start, current_end, provider, provider_ref, membership_id, created_at)
     VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
    orderId, m.account_id, plan.id, evt.periodStart, evt.periodEnd + RENEWAL_GRACE_MS, provider, evt.invoiceRef, m.id, ctx.now,
  );
  await grantDue(ctx, [orderId]);
  await syncTier(ctx, m.account_id);
  await ctx.jobs.dispatch({ type: "referral.subscribed", accountId: m.account_id });
  return orderId;
}

/** Status, cancellation at period end and renewal date as the provider reports them */
export async function applySubscription(ctx: Ctx, provider: string, evt: SubscriptionEvent): Promise<void> {
  const m = await find(ctx, provider, evt.subscriptionRef, evt.meta.orderId);
  if (!m || evt.at < m.synced_at) return;
  // Checkout reports the subscription before its first invoice is paid; that does not undo a later state
  const status = evt.status === "incomplete" && m.status !== "incomplete" ? m.status : evt.status;
  const ended = status === "canceled";
  await run(
    ctx.db.primary("commerce"),
    `UPDATE memberships SET provider_ref = ?1, customer_ref = COALESCE(customer_ref, ?2), card_last4 = COALESCE(?3, card_last4), status = ?4,
       cancel_at_end = ?5, current_end = CASE WHEN ?6 > 0 THEN ?6 ELSE current_end END, plan_id = COALESCE(?7, plan_id),
       next_plan_id = CASE WHEN ?8 OR next_plan_id = COALESCE(?7, plan_id) THEN NULL ELSE next_plan_id END, synced_at = ?9, updated_at = ?10
     WHERE id = ?11`,
    evt.subscriptionRef, evt.customerRef, evt.cardLast4 ?? null, status, ended ? 0 : evt.cancelAtEnd ? 1 : 0, evt.currentEnd,
    evt.meta.planId ?? null, ended ? 1 : 0, evt.at, ctx.now, m.id,
  );
}

async function applyAll(ctx: Ctx, events: PaymentEvent[]): Promise<void> {
  for (const e of events) await applyPaymentEvent(ctx, ctx.payments.id, e);
}

async function provide(ctx: Ctx, m: MembershipRow, change: SubscriptionChange, changeEnd = m.current_end): Promise<void> {
  if (!m.provider_ref || m.provider !== ctx.payments.id) throw new AppError("conflict");
  await applyAll(ctx, await ctx.payments.updateSubscription(m.provider_ref, change, { now: ctx.now, currentEnd: m.current_end, changeEnd }));
}

export async function membershipOf(ctx: Ctx, accountId: string): Promise<MembershipView | null> {
  const db = ctx.db.get("commerce");
  const m = await live(ctx, accountId, db);
  const plan = m ? await planOf(db, m.plan_id) : null;
  if (!m || !plan) return null;
  return {
    id: m.id,
    planId: plan.id,
    tier: plan.tier,
    period: plan.period,
    priceMinor: plan.price_minor,
    currency: plan.currency,
    status: m.status === "past_due" ? "past_due" : "active",
    cancelAtEnd: !!m.cancel_at_end,
    renewsAt: m.current_end,
    nextPlanId: m.next_plan_id,
    cardLast4: m.card_last4,
  };
}

/**
 * Cancel at the end of the paid time, or resume before then. Cancelling also drops a downgrade waiting for the
 * renewal. The row is updated at once; the provider's webhook confirms it.
 */
export async function setCancelAtEnd(ctx: Ctx, accountId: string, cancel: boolean): Promise<void> {
  const m = await live(ctx, accountId);
  if (!m) throw new AppError("not_found");
  if (!!m.cancel_at_end === cancel) return;
  await provide(ctx, m, { op: cancel ? "cancel_at_end" : "resume" });
  await run(
    ctx.db.primary("commerce"),
    "UPDATE memberships SET cancel_at_end = ?, next_plan_id = CASE WHEN ? THEN NULL ELSE next_plan_id END, synced_at = MAX(synced_at, ?), updated_at = ? WHERE id = ? AND status IN ('active', 'past_due')",
    cancel ? 1 : 0, cancel ? 1 : 0, ctx.now, ctx.now, m.id,
  );
}

/**
 * Plan change. A higher tier, or yearly billing of the same tier, starts now: the provider charges the difference for
 * the rest of the period (proration) and that invoice adds the new period. Anything lower starts with the next
 * renewal. Choosing the current plan again drops a waiting downgrade.
 */
export async function changePlan(ctx: Ctx, accountId: string, planId: string, describe: Describe): Promise<void> {
  const db = ctx.db.primary("commerce");
  const m = await live(ctx, accountId);
  if (!m) throw new AppError("not_found");
  // A renewal that could not be charged is settled first (new card in the billing portal)
  if (m.status === "past_due") throw new AppError("conflict");
  const [cur, next] = await Promise.all([planOf(db, m.plan_id), planOf(db, planId)]);
  if (!cur || !next || !next.active) throw new AppError("not_found");
  if (next.id === cur.id && !m.next_plan_id) return;
  const upgrade = next.tier > cur.tier || (next.tier === cur.tier && next.period === "year" && cur.period === "month");
  const change: SubscriptionChange = {
    op: "change",
    when: upgrade ? "now" : "renewal",
    amountMinor: next.price_minor,
    currency: next.currency,
    interval: next.period,
    description: describe({ kind: "subscription", tier: next.tier, period: next.period }),
    meta: { orderId: m.id, planId: next.id },
  };
  // Changing the billing interval starts a new period now
  await provide(ctx, m, change, next.period === cur.period ? m.current_end : ctx.now + next.period_days * DAY_MS);
  await run(
    db,
    "UPDATE memberships SET next_plan_id = ?, cancel_at_end = CASE WHEN ? THEN 0 ELSE cancel_at_end END, synced_at = MAX(synced_at, ?), updated_at = ? WHERE id = ?",
    upgrade || next.id === cur.id ? null : next.id, upgrade ? 1 : 0, ctx.now, ctx.now, m.id,
  );
}

/** Provider page for the saved card and invoices, for the account's newest membership */
export async function billingPortal(ctx: Ctx, accountId: string, returnUrl: string): Promise<string> {
  const m = await one<{ customer_ref: string }>(
    ctx.db.get("commerce"),
    "SELECT customer_ref FROM memberships WHERE account_id = ? AND customer_ref IS NOT NULL AND provider = ? ORDER BY id DESC LIMIT 1",
    accountId, ctx.payments.id,
  );
  if (!m) throw new AppError("not_found");
  return ctx.payments.billingPortal({ customerRef: m.customer_ref, returnUrl });
}

/** Stops renewals at once; periods already paid run to their end (refunds go through the orders) */
async function stop(ctx: Ctx, m: MembershipRow): Promise<void> {
  if (m.status === "canceled") return;
  if (m.provider_ref && m.provider === ctx.payments.id) await provide(ctx, m, { op: "cancel_now" });
  await run(
    ctx.db.primary("commerce"),
    "UPDATE memberships SET status = 'canceled', cancel_at_end = 0, next_plan_id = NULL, synced_at = MAX(synced_at, ?), updated_at = ? WHERE id = ?",
    ctx.now, ctx.now, m.id,
  );
}

/** Staff stop a member's renewals; also run when a membership charge is disputed */
export async function stopMembership(ctx: Ctx, membershipId: string): Promise<void> {
  const m = await one<MembershipRow>(ctx.db.primary("commerce"), "SELECT * FROM memberships WHERE id = ?", membershipId);
  if (!m) throw new AppError("not_found");
  await stop(ctx, m);
}

/**
 * Sandbox only: the provider's next renewal of the account's membership. A membership set to cancel ends instead;
 * outcome "failed" is a declined renewal charge. Returns what happened.
 */
export async function simulateRenewal(ctx: Ctx, accountId: string, outcome: "paid" | "failed"): Promise<"renewed" | "failed" | "canceled"> {
  if (ctx.payments.id !== "sandbox") throw new AppError("not_found");
  const db = ctx.db.primary("commerce");
  const m = await one<MembershipRow>(db, "SELECT * FROM memberships WHERE account_id = ? AND status IN ('active', 'past_due') ORDER BY id DESC LIMIT 1", accountId);
  if (!m?.provider_ref) throw new AppError("not_found");
  const base = { subscriptionRef: m.provider_ref, customerRef: m.customer_ref, at: ctx.now };
  if (m.cancel_at_end) {
    await applyPaymentEvent(ctx, "sandbox", { ...base, kind: "subscription", eventId: `sbx_${crypto.randomUUID()}`, status: "canceled", cancelAtEnd: false, currentEnd: m.current_end, meta: {} });
    return "canceled";
  }
  const plan = (await planOf(db, m.next_plan_id ?? m.plan_id))!;
  await applyPaymentEvent(ctx, "sandbox", {
    ...base,
    kind: "invoice",
    eventId: `sbx_${crypto.randomUUID()}`,
    status: outcome,
    invoiceRef: `sbxin_${crypto.randomUUID()}`,
    reason: "cycle",
    amountMinor: plan.price_minor,
    currency: plan.currency,
    periodStart: m.current_end,
    periodEnd: m.current_end + plan.period_days * DAY_MS,
    meta: { orderId: m.id, planId: plan.id },
  });
  return outcome === "paid" ? "renewed" : "failed";
}

/** The first invoice the sandbox checkout settles a membership checkout with (free when the checkout had a trial) */
export async function sandboxFirstInvoice(ctx: Ctx, orderId: string): Promise<InvoiceEvent | null> {
  const db = ctx.db.primary("commerce");
  const m = await one<MembershipRow>(db, "SELECT * FROM memberships WHERE id = ?", orderId);
  const plan = m ? await planOf(db, m.plan_id) : null;
  if (!m || !plan) return null;
  const trial = await trialEnd(ctx, m.account_id, plan.tier);
  return {
    kind: "invoice",
    eventId: `sbx_${orderId}_paid`,
    status: "paid",
    subscriptionRef: `sbxsub_${orderId}`,
    customerRef: `sbxcus_${m.account_id}`,
    invoiceRef: `sbxin_${orderId}`,
    reason: "create",
    amountMinor: trial ? 0 : plan.price_minor,
    currency: plan.currency,
    periodStart: ctx.now,
    periodEnd: trial ?? ctx.now + plan.period_days * DAY_MS,
    meta: { orderId, planId: plan.id },
    cardLast4: "4242",
    at: ctx.now,
  };
}
