import { AppError, sandboxPaymentProvider, type PaymentEvent } from "@app/core";
import { beforeEach, describe, expect, it } from "vitest";
import * as characters from "../characters/index.ts";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import {
  RENEWAL_GRACE_MS, adminOrders, applyPaymentEvent, balance, changePlan, createOrder, membershipOf, processRefund, requestRefund, sandboxFirstInvoice, setCancelAtEnd,
  simulateRenewal, stopMembership, subscriptionTick, subscriptionsOf,
} from "./index.ts";

const DAY = 86_400_000;
const T0 = 1_000 * DAY;
const opts = { returnUrl: (id: string) => `https://app.test/membership?order=${id}`, describe: () => "plan" };

let env: TestEnv;
let ctx: Ctx;
const at = (now: number): Ctx => ({ ...ctx, now });

beforeEach(() => {
  env = testEnv({ ...CONFIG_DEFAULTS });
  env.core.exec("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('u1', 'human', 'u1', 'U1', 0, 0)");
  ctx = { ...testCtx(env, null, T0), payments: sandboxPaymentProvider("secret", "https://app.test") };
});

const tier = () => (env.core.prepare("SELECT tier FROM accounts WHERE id = 'u1'").get() as { tier: number }).tier;
const orders = () => env.commerce.prepare("SELECT id, status, amount_minor, quantity, provider_ref FROM orders ORDER BY id").all() as Array<{ id: string; status: string; amount_minor: number; quantity: number; provider_ref: string }>;
const grants = () => env.commerce.prepare("SELECT delta FROM points_ledger WHERE reason = 'subscription_grant' ORDER BY id").all().map((r) => (r as { delta: number }).delta);
const row = () => env.commerce.prepare("SELECT * FROM memberships ORDER BY id DESC LIMIT 1").get() as { id: string; status: string; cancel_at_end: number; current_end: number; plan_id: string; next_plan_id: string | null; provider_ref: string };

/** Checkout and the sandbox's first invoice, as the sandbox checkout link settles it */
async function subscribe(c: Ctx, planId: string): Promise<string> {
  const { orderId } = await createOrder(c, "u1", { kind: "subscription", planId }, opts);
  await applyPaymentEvent(c, "sandbox", (await sandboxFirstInvoice(c, orderId))!);
  return orderId;
}

describe("memberships", () => {
  it("the first invoice fulfils the checkout order once; renewals add periods without a gap", async () => {
    const { orderId } = await createOrder(ctx, "u1", { kind: "subscription", planId: "basic_month" }, opts);
    const first = (await sandboxFirstInvoice(ctx, orderId))!;
    await applyPaymentEvent(ctx, "sandbox", first);
    await applyPaymentEvent(ctx, "sandbox", first);
    await applyPaymentEvent(ctx, "sandbox", { ...first, eventId: "redelivered" });
    expect(orders()).toEqual([{ id: orderId, status: "paid", amount_minor: 299, quantity: 30, provider_ref: `sbxin_${orderId}` }]);
    expect(tier()).toBe(1);
    expect(grants()).toEqual([300]);
    const m = await membershipOf(ctx, "u1");
    expect(m).toMatchObject({ id: orderId, planId: "basic_month", status: "active", cancelAtEnd: false, renewsAt: T0 + 30 * DAY, cardLast4: "4242" });

    // The renewal is billed at the period end; the grace keeps the tier until it lands
    await subscriptionTick(at(T0 + 30 * DAY + 3_600_000));
    expect(tier()).toBe(1);
    const renewal = at(T0 + 30 * DAY + 3_600_000);
    expect(await simulateRenewal(renewal, "u1", "paid")).toBe("renewed");
    expect(orders()).toHaveLength(2);
    expect((await subscriptionsOf(renewal, "u1")).map((s) => [s.start - T0, s.end - T0])).toEqual([
      [0, 30 * DAY + RENEWAL_GRACE_MS],
      [30 * DAY, 60 * DAY + RENEWAL_GRACE_MS],
    ]);
    expect(grants()).toEqual([300, 300]);
    expect((await membershipOf(renewal, "u1"))?.renewsAt).toBe(T0 + 60 * DAY);
  });

  it("refuses a second checkout while one renews, and defers the first charge past a running prepaid period", async () => {
    await subscribe(ctx, "basic_month");
    await expect(createOrder(ctx, "u1", { kind: "subscription", planId: "blue_month" }, opts)).rejects.toMatchObject({ code: "membership_active" });

    // Another account with a complimentary Blue period ending in 20 days
    env.core.exec("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('u2', 'human', 'u2', 'U2', 0, 0)");
    env.commerce.exec(`INSERT INTO subscriptions (id, account_id, plan_id, status, current_start, current_end, provider, created_at) VALUES ('comp', 'u2', 'blue_month', 'active', ${T0}, ${T0 + 20 * DAY}, 'admin', ${T0})`);
    const { orderId } = await createOrder(ctx, "u2", { kind: "subscription", planId: "blue_month" }, opts);
    const first = (await sandboxFirstInvoice(ctx, orderId))!;
    expect([first.amountMinor, first.periodEnd]).toEqual([0, T0 + 20 * DAY]);
    await applyPaymentEvent(ctx, "sandbox", first);
    expect(env.commerce.prepare("SELECT status, amount_minor FROM orders WHERE id = ?").get(orderId)).toEqual({ status: "paid", amount_minor: 0 });
    expect(env.commerce.prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE account_id = 'u2'").get()).toEqual({ n: 1 });
    expect((await membershipOf(ctx, "u2"))?.renewsAt).toBe(T0 + 20 * DAY);
  });

  it("cancels at the end of the paid time, resumes before then, and ends at the renewal it skipped", async () => {
    await subscribe(ctx, "blue_month");
    await setCancelAtEnd(ctx, "u1", true);
    expect(await membershipOf(ctx, "u1")).toMatchObject({ cancelAtEnd: true });
    await setCancelAtEnd(ctx, "u1", false);
    expect(await membershipOf(ctx, "u1")).toMatchObject({ cancelAtEnd: false });

    // A renewing membership gets no expiry reminder; one set to cancel does
    await subscriptionTick(at(T0 + 28 * DAY));
    expect(env.jobs.filter((j) => j.type === "notify")).toEqual([]);
    await setCancelAtEnd(at(T0 + 28 * DAY), "u1", true);
    await subscriptionTick(at(T0 + 28 * DAY + 1));
    expect(env.jobs.filter((j) => j.type === "notify").map((j) => (j as { kind: string }).kind)).toEqual(["membership_expiring"]);

    expect(await simulateRenewal(at(T0 + 30 * DAY), "u1", "paid")).toBe("canceled");
    expect(row().status).toBe("canceled");
    expect(await membershipOf(at(T0 + 30 * DAY), "u1")).toBeNull();
    expect(tier()).toBe(2);
    await subscriptionTick(at(T0 + 30 * DAY + RENEWAL_GRACE_MS));
    expect(tier()).toBe(0);
    await expect(setCancelAtEnd(at(T0 + 30 * DAY), "u1", false)).rejects.toMatchObject({ code: "not_found" });
  });

  it("a declined renewal marks it past due and tells the account; unpaid, the tier lapses after the grace", async () => {
    await subscribe(ctx, "basic_month");
    const due = at(T0 + 30 * DAY + 3_600_000);
    expect(await simulateRenewal(due, "u1", "failed")).toBe("failed");
    expect(row().status).toBe("past_due");
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "u1", kind: "membership_payment_failed", actorId: "", subjectId: row().id });
    await expect(changePlan(due, "u1", "blue_month", opts.describe)).rejects.toMatchObject({ code: "conflict" });
    await subscriptionTick(at(T0 + 30 * DAY + RENEWAL_GRACE_MS));
    expect(tier()).toBe(0);
    // The retry that finally succeeds restores it
    expect(await simulateRenewal(at(T0 + 31 * DAY + 1), "u1", "paid")).toBe("renewed");
    expect(row().status).toBe("active");
    expect(tier()).toBe(1);
  });

  it("upgrades now with the prorated charge; downgrades at the next renewal", async () => {
    await subscribe(ctx, "basic_month");
    const mid = at(T0 + 10 * DAY);
    await changePlan(mid, "u1", "blue_month", opts.describe);
    expect(tier()).toBe(2);
    expect(row()).toMatchObject({ plan_id: "blue_month", next_plan_id: null, current_end: T0 + 30 * DAY });
    expect((await subscriptionsOf(mid, "u1")).map((s) => [s.planId, s.start - T0, s.end - T0])).toContainEqual(["blue_month", 10 * DAY, 30 * DAY + RENEWAL_GRACE_MS]);
    expect(grants()).toEqual([300, 1000]);

    await changePlan(mid, "u1", "basic_month", opts.describe);
    expect(row()).toMatchObject({ plan_id: "blue_month", next_plan_id: "basic_month" });
    expect(tier()).toBe(2);
    expect(await membershipOf(mid, "u1")).toMatchObject({ nextPlanId: "basic_month" });
    // Choosing the current plan again drops the downgrade
    await changePlan(mid, "u1", "blue_month", opts.describe);
    expect(row().next_plan_id).toBeNull();
    await changePlan(mid, "u1", "basic_month", opts.describe);

    const renewal = at(T0 + 30 * DAY);
    await simulateRenewal(renewal, "u1", "paid");
    expect(row()).toMatchObject({ plan_id: "basic_month", next_plan_id: null });
    await subscriptionTick(at(T0 + 30 * DAY + RENEWAL_GRACE_MS));
    expect(tier()).toBe(1);
  });

  it("switching to yearly starts a year now", async () => {
    await subscribe(ctx, "blue_month");
    const mid = at(T0 + 10 * DAY);
    await changePlan(mid, "u1", "blue_year", opts.describe);
    expect(row()).toMatchObject({ plan_id: "blue_year", current_end: T0 + 375 * DAY });
    expect(await membershipOf(mid, "u1")).toMatchObject({ period: "year", renewsAt: T0 + 375 * DAY });
  });

  it("a refunded renewal ends its period; a disputed one also stops the renewals", async () => {
    await subscribe(ctx, "basic_month");
    const later = at(T0 + 30 * DAY);
    await simulateRenewal(later, "u1", "paid");
    const renewal = orders()[1]!;
    // Stripe's charge events of a subscription name the invoice, not the order
    const charge = (status: "refunded" | "disputed", eventId: string, invoiceRef = renewal.provider_ref): PaymentEvent => ({ kind: "order", eventId, orderId: "", invoiceRef, status, amountMinor: 299, currency: "USD" });
    await applyPaymentEvent(later, "sandbox", charge("refunded", "r1"));
    expect(orders()[1]?.status).toBe("refunded");
    expect(env.commerce.prepare("SELECT status FROM subscriptions WHERE id = ?").get(renewal.id)).toEqual({ status: "canceled" });
    expect(row().status).toBe("active");

    await simulateRenewal(at(T0 + 60 * DAY), "u1", "paid");
    await applyPaymentEvent(at(T0 + 61 * DAY), "sandbox", charge("disputed", "d1", orders()[2]!.provider_ref));
    expect(orders()[2]?.status).toBe("disputed");
    expect(row().status).toBe("canceled");
  });

  it("admin refunds of a membership order stop its renewals, go through the provider and revoke the period", async () => {
    const orderId = await subscribe(ctx, "basic_month");
    expect((await adminOrders(ctx, {}, 10))[0]).toMatchObject({ id: orderId, renews: true });
    expect(await requestRefund(ctx, orderId)).toEqual({ stoppedMembership: orderId });
    expect(row().status).toBe("canceled");
    expect((await adminOrders(ctx, {}, 10))[0]?.renews).toBe(false);
    await processRefund(ctx, orderId);
    expect(orders()[0]?.status).toBe("refunded");
    expect(tier()).toBe(0);
    expect((await balance(ctx, "u1")).balance).toBe(0);
    // The retried action stops nothing again
    expect(await requestRefund(ctx, orderId)).toEqual({ stoppedMembership: null });
  });

  it("refunding an earlier charge of a stopped membership stops nothing", async () => {
    const orderId = await subscribe(ctx, "basic_month");
    await stopMembership(ctx, orderId);
    expect(await requestRefund(ctx, orderId)).toEqual({ stoppedMembership: null });
  });

  it("ignores subscription events older than the last one applied", async () => {
    await subscribe(ctx, "basic_month");
    const m = row();
    const evt = (eventId: string, cancelAtEnd: boolean, when: number): PaymentEvent => ({
      kind: "subscription", eventId, subscriptionRef: m.provider_ref, customerRef: null, status: "active", cancelAtEnd, currentEnd: m.current_end, meta: {}, at: when,
    });
    await applyPaymentEvent(ctx, "sandbox", evt("newer", true, T0 + 5_000));
    await applyPaymentEvent(ctx, "sandbox", evt("older", false, T0 + 1_000));
    expect(row().cancel_at_end).toBe(1);
  });

  it("staff stop the renewals at once; paid time stays", async () => {
    const orderId = await subscribe(ctx, "blue_month");
    await stopMembership(ctx, orderId);
    expect(row().status).toBe("canceled");
    expect(tier()).toBe(2);
    expect(await membershipOf(ctx, "u1")).toBeNull();
    await expect(stopMembership(ctx, "nope")).rejects.toBeInstanceOf(AppError);
    // A new checkout is possible again
    await expect(createOrder(ctx, "u1", { kind: "subscription", planId: "blue_month" }, opts)).resolves.toMatchObject({ orderId: expect.any(String) });
  });
});

describe("permanent Character slots", () => {
  const slotEvent = (orderId: string, status: "paid" | "refunded" | "disputed" | "dispute_lost" | "dispute_won", eventId = `${status}_${orderId}`): PaymentEvent =>
    ({ kind: "order", eventId, orderId, status, amountMinor: 999, currency: "USD" });
  const extra = async (c: Ctx) => (await characters.slotsOf(c, "u1")).extra;

  it("a dollar slot is paid once at the permanent price and never ends", async () => {
    const { orderId } = await createOrder(ctx, "u1", { kind: "character_slot" }, opts);
    expect(env.commerce.prepare("SELECT sku, quantity, amount_minor FROM orders WHERE id = ?").get(orderId)).toEqual({ sku: "permanent", quantity: 0, amount_minor: 999 });
    await applyPaymentEvent(ctx, "sandbox", slotEvent(orderId, "paid"));
    await applyPaymentEvent(ctx, "sandbox", slotEvent(orderId, "paid", "again"));
    expect(await extra(ctx)).toEqual([{ id: orderId, method: "order", paidUntil: null, renew: false }]);
    const later = at(T0 + 3650 * DAY);
    await characters.slotTick(later);
    expect(await extra(later)).toHaveLength(1);
    expect(await characters.allowance(later, "u1")).toBe(2);
  });

  it("a refund or a lost dispute removes it; a won dispute gives it back", async () => {
    const refunded = (await createOrder(ctx, "u1", { kind: "character_slot" }, opts)).orderId;
    await applyPaymentEvent(ctx, "sandbox", slotEvent(refunded, "paid"));
    await applyPaymentEvent(at(T0 + DAY), "sandbox", slotEvent(refunded, "refunded"));
    expect(await extra(at(T0 + DAY))).toEqual([]);

    const disputed = (await createOrder(ctx, "u1", { kind: "character_slot" }, opts)).orderId;
    await applyPaymentEvent(ctx, "sandbox", slotEvent(disputed, "paid"));
    await applyPaymentEvent(at(T0 + DAY), "sandbox", slotEvent(disputed, "dispute_lost"));
    expect(await extra(at(T0 + 2 * DAY))).toEqual([]);
    await applyPaymentEvent(at(T0 + 3 * DAY), "sandbox", slotEvent(disputed, "dispute_won"));
    expect(await extra(at(T0 + 3 * DAY))).toEqual([{ id: disputed, method: "order", paidUntil: null, renew: false }]);
    expect(env.commerce.prepare("SELECT status FROM orders WHERE id = ?").get(disputed)).toEqual({ status: "paid" });
  });

  it("a 30-day dollar slot bought before runs to its end", async () => {
    env.core.exec(`INSERT INTO character_slots (id, owner_id, method, paid_until, renew, periods, last_order, created_at) VALUES ('old', 'u1', 'order', ${T0 + 10 * DAY}, 0, 1, 'old', ${T0})`);
    expect(await extra(ctx)).toEqual([{ id: "old", method: "order", paidUntil: T0 + 10 * DAY, renew: false }]);
    expect(await extra(at(T0 + 11 * DAY))).toEqual([]);
  });
});
