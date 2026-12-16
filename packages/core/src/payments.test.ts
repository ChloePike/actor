import { describe, expect, it } from "vitest";
import { STRIPE_VERSION, hmacHex, stripeEventToPayment, stripeForm, stripePaymentProvider, verifyStripeSignature } from "./payments.ts";

const SECRET = "whsec_test";

async function signed(body: string, t: number) {
  return `t=${t},v1=${await hmacHex(SECRET, `${t}.${body}`)}`;
}

describe("stripe webhook signature", () => {
  const body = '{"id":"evt_1"}';
  it("accepts a fresh signature, also among several v1 entries", async () => {
    expect(await verifyStripeSignature(SECRET, await signed(body, 1000), body, 1010)).toBe(true);
    expect(await verifyStripeSignature(SECRET, `t=1000,v1=${"0".repeat(64)},${(await signed(body, 1000)).split(",")[1]}`, body, 1000)).toBe(true);
  });
  it("rejects a tampered body, a stale timestamp or a missing header", async () => {
    expect(await verifyStripeSignature(SECRET, await signed(body, 1000), '{"id":"evt_2"}', 1000)).toBe(false);
    expect(await verifyStripeSignature(SECRET, await signed(body, 1000), body, 1000 + 301)).toBe(false);
    expect(await verifyStripeSignature(SECRET, "", body, 1000)).toBe(false);
  });
});

describe("stripe events", () => {
  const session = (o: Record<string, unknown>) => ({ client_reference_id: "ord_1", amount_total: 999, currency: "usd", ...o });
  it("maps checkout and refund events to order events", () => {
    expect(stripeEventToPayment({ id: "e1", type: "checkout.session.completed", data: { object: session({ payment_status: "paid" }) } })).toEqual({ kind: "order", eventId: "e1", orderId: "ord_1", status: "paid", amountMinor: 999, currency: "USD" });
    expect(stripeEventToPayment({ id: "e2", type: "checkout.session.completed", data: { object: session({ payment_status: "unpaid" }) } })).toBeNull();
    expect(stripeEventToPayment({ id: "e3", type: "checkout.session.async_payment_succeeded", data: { object: session({}) } })?.status).toBe("paid");
    expect(stripeEventToPayment({ id: "e4", type: "checkout.session.expired", data: { object: session({}) } })?.status).toBe("failed");
    expect(stripeEventToPayment({ id: "e5", type: "charge.refunded", data: { object: { refunded: true, amount: 999, currency: "usd", metadata: { order_id: "ord_1" } } } })?.status).toBe("refunded");
    expect(stripeEventToPayment({ id: "e6", type: "charge.refunded", data: { object: { refunded: false, amount: 999, currency: "usd", metadata: { order_id: "ord_1" } } } })).toBeNull();
    expect(stripeEventToPayment({ id: "e7", type: "customer.created", data: { object: {} } })).toBeNull();
    const dispute = (status: string) => ({ amount: 999, currency: "usd", status, payment_intent: "pi_1" });
    expect(stripeEventToPayment({ id: "e8", type: "charge.dispute.created", data: { object: dispute("needs_response") } }, { orderId: "ord_1" })?.status).toBe("disputed");
    expect(stripeEventToPayment({ id: "e9", type: "charge.dispute.closed", data: { object: dispute("lost") } }, { orderId: "ord_1" })?.status).toBe("dispute_lost");
    expect(stripeEventToPayment({ id: "e10", type: "charge.dispute.closed", data: { object: dispute("won") } }, { orderId: "ord_1" })?.status).toBe("dispute_won");
    expect(stripeEventToPayment({ id: "e12", type: "charge.dispute.closed", data: { object: dispute("warning_closed") } }, { orderId: "ord_1" })?.status).toBe("dispute_won");
    expect(stripeEventToPayment({ id: "e11", type: "charge.dispute.created", data: { object: dispute("needs_response") } })).toBeNull();
  });
});

describe("stripe api calls", () => {
  it("encodes nested params", () => {
    expect(stripeForm({ a: 1, b: { c: "x y", d: { 0: { e: true } } }, skip: undefined })).toEqual(["a=1", "b%5Bc%5D=x%20y", "b%5Bd%5D%5B0%5D%5Be%5D=true"]);
  });

  it("creates a checkout session with the order as reference and idempotency key", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: "cs_1", url: "https://checkout.stripe.com/c/cs_1" }));
    }) as unknown as typeof fetch;
    const p = stripePaymentProvider("sk_test", SECRET, fetcher);
    const r = await p.createCheckout({ orderId: "ord_1", amountMinor: 999, currency: "USD", description: "1200 points", returnUrl: "https://app.test/points?order=ord_1" });
    expect(r).toEqual({ redirectUrl: "https://checkout.stripe.com/c/cs_1", providerRef: "cs_1" });
    const body = new URLSearchParams(String(calls[0]?.init.body));
    expect(calls[0]?.url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect((calls[0]?.init.headers as Record<string, string>)["idempotency-key"]).toBe("checkout:ord_1");
    expect(body.get("client_reference_id")).toBe("ord_1");
    expect(body.get("line_items[0][price_data][currency]")).toBe("usd");
    expect(body.get("line_items[0][price_data][unit_amount]")).toBe("999");
    expect(body.get("payment_intent_data[metadata][order_id]")).toBe("ord_1");
  });

  it("refunds the checkout's PaymentIntent with the order as idempotency key", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(url.includes("/checkout/sessions/") ? { payment_intent: "pi_1" } : { id: "re_1" }));
    }) as unknown as typeof fetch;
    const evt = await stripePaymentProvider("sk_test", SECRET, fetcher).refund({ orderId: "ord_1", providerRef: "cs_1", amountMinor: 999, currency: "USD" });
    expect(evt).toBeNull();
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual(["GET https://api.stripe.com/v1/checkout/sessions/cs_1", "POST https://api.stripe.com/v1/refunds"]);
    expect((calls[1]?.init.headers as Record<string, string>)["idempotency-key"]).toBe("refund:ord_1");
    const body = new URLSearchParams(String(calls[1]?.init.body));
    expect([body.get("payment_intent"), body.get("metadata[order_id]")]).toEqual(["pi_1", "ord_1"]);
  });

  it("surfaces Stripe errors", async () => {
    const fetcher = (async () => new Response(JSON.stringify({ error: { code: "amount_too_small", message: "too small" } }), { status: 400 })) as unknown as typeof fetch;
    await expect(stripePaymentProvider("sk_test", SECRET, fetcher).createCheckout({ orderId: "ord_1", amountMinor: 1, currency: "USD", description: "x", returnUrl: "https://app.test/" })).rejects.toThrow(/amount_too_small/);
  });

  it("finds a disputed order through the PaymentIntent's metadata", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ metadata: { order_id: "ord_1" } }));
    }) as unknown as typeof fetch;
    const body = JSON.stringify({ id: "evt_d", type: "charge.dispute.created", data: { object: { payment_intent: "pi_1", amount: 999, currency: "usd", status: "needs_response" } } });
    const t = Math.floor(Date.now() / 1000);
    const req = new Request("https://app.test/", { method: "POST", body, headers: { "stripe-signature": await signed(body, t) } });
    expect(await stripePaymentProvider("sk_test", SECRET, fetcher).parseWebhook(req)).toEqual({ kind: "order", eventId: "evt_d", orderId: "ord_1", status: "disputed", amountMinor: 999, currency: "USD" });
    expect(calls).toEqual(["https://api.stripe.com/v1/payment_intents/pi_1"]);
  });

  /** Records calls and answers by path */
  function fake(answers: Record<string, { status?: number; body: unknown }>) {
    const calls: Array<{ method: string; url: string; body: URLSearchParams; headers: Record<string, string> }> = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ method: String(init.method), url, body: new URLSearchParams(String(init.body ?? "")), headers: init.headers as Record<string, string> });
      const key = Object.keys(answers).find((k) => `${init.method} ${url}`.includes(k));
      const a = key ? answers[key]! : { body: {} };
      return new Response(JSON.stringify(a.body), { status: a.status ?? 200 });
    }) as unknown as typeof fetch;
    return { calls, provider: stripePaymentProvider("sk_test", SECRET, fetcher) };
  }

  it("starts a subscription checkout with a recurring inline price, the plan as metadata and an optional trial", async () => {
    const { calls, provider } = fake({ "/checkout/sessions": { body: { id: "cs_1", url: "https://checkout.stripe.com/c/cs_1" } } });
    await provider.createCheckout({ orderId: "ord_1", amountMinor: 799, currency: "USD", description: "Blue", returnUrl: "https://app.test/membership", subscription: { interval: "month", meta: { orderId: "ord_1", planId: "blue_month" }, trialEnd: 1_700_000_000_000 } });
    const b = calls[0]!.body;
    expect(b.get("mode")).toBe("subscription");
    expect(b.get("line_items[0][price_data][recurring][interval]")).toBe("month");
    expect(b.get("subscription_data[metadata][plan_id]")).toBe("blue_month");
    expect(b.get("subscription_data[trial_end]")).toBe("1700000000");
    expect(b.get("payment_intent_data[metadata][order_id]")).toBeNull();
    expect(calls[0]!.headers["stripe-version"]).toBe(STRIPE_VERSION);
  });

  it("refunds a subscription order through its invoice's PaymentIntent", async () => {
    const { calls, provider } = fake({ "/invoices/in_1": { body: { payment_intent: "pi_9" } }, "/refunds": { body: { id: "re_1" } } });
    await provider.refund({ orderId: "ord_2", providerRef: "in_1", amountMinor: 799, currency: "USD" });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["GET https://api.stripe.com/v1/invoices/in_1", "POST https://api.stripe.com/v1/refunds"]);
    expect(calls[1]!.body.get("payment_intent")).toBe("pi_9");
  });

  it("finds the invoice behind a refunded subscription charge", async () => {
    const { provider } = fake({ "/payment_intents/pi_9": { body: { metadata: {}, invoice: "in_1" } } });
    const body = JSON.stringify({ id: "evt_r", type: "charge.refunded", data: { object: { payment_intent: "pi_9", refunded: true, amount: 799, currency: "usd", metadata: {} } } });
    const req = new Request("https://app.test/", { method: "POST", body, headers: { "stripe-signature": await signed(body, Math.floor(Date.now() / 1000)) } });
    expect(await provider.parseWebhook(req)).toEqual({ kind: "order", eventId: "evt_r", orderId: "", invoiceRef: "in_1", status: "refunded", amountMinor: 799, currency: "USD" });
  });

  it("cancels at period end after releasing a pending downgrade, and stops at once", async () => {
    const { calls, provider } = fake({ "GET https://api.stripe.com/v1/subscriptions/sub_1": { body: { id: "sub_1", schedule: "sub_sched_1", items: { data: [{ id: "si_1", price: { id: "price_1" } }] } } } });
    const state = { now: 0, currentEnd: 0, changeEnd: 0 };
    expect(await provider.updateSubscription("sub_1", { op: "cancel_at_end" }, state)).toEqual([]);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET https://api.stripe.com/v1/subscriptions/sub_1",
      "POST https://api.stripe.com/v1/subscription_schedules/sub_sched_1/release",
      "POST https://api.stripe.com/v1/subscriptions/sub_1",
    ]);
    expect(calls[2]!.body.get("cancel_at_period_end")).toBe("true");
    await provider.updateSubscription("sub_1", { op: "cancel_now" }, state);
    expect(calls.at(-1)?.method).toBe("DELETE");
  });

  const change = (when: "now" | "renewal") => ({ op: "change" as const, when, amountMinor: 7999, currency: "USD", interval: "year" as const, description: "Blue yearly", meta: { orderId: "ord_1", planId: "blue_year" } });
  const sub = { id: "sub_1", schedule: null, metadata: { order_id: "ord_1", plan_id: "blue_month" }, items: { data: [{ id: "si_1", price: { id: "price_1" } }] } };

  it("upgrades with proration charged now; a declined card is card_declined", async () => {
    const ok = fake({ "GET https://api.stripe.com/v1/subscriptions/sub_1": { body: sub }, "/products": { body: { id: "prod_1" } } });
    await ok.provider.updateSubscription("sub_1", change("now"), { now: 0, currentEnd: 0, changeEnd: 0 });
    const b = ok.calls.at(-1)!.body;
    expect([b.get("items[0][id]"), b.get("items[0][price_data][product]"), b.get("items[0][price_data][recurring][interval]"), b.get("proration_behavior"), b.get("metadata[plan_id]")]).toEqual(["si_1", "prod_1", "year", "always_invoice", "blue_year"]);
    const declined = fake({ "GET https://api.stripe.com/v1/subscriptions/sub_1": { body: sub }, "/products": { body: { id: "prod_1" } }, "POST https://api.stripe.com/v1/subscriptions/sub_1": { status: 402, body: { error: { code: "card_declined" } } } });
    await expect(declined.provider.updateSubscription("sub_1", change("now"), { now: 0, currentEnd: 0, changeEnd: 0 })).rejects.toMatchObject({ code: "card_declined" });
  });

  it("downgrades through a schedule: the current phase as it is, then the new price with the new plan's metadata", async () => {
    const { calls, provider } = fake({
      "GET https://api.stripe.com/v1/subscriptions/sub_1": { body: sub },
      "POST https://api.stripe.com/v1/subscription_schedules": { body: { id: "sub_sched_1", current_phase: { start_date: 100, end_date: 200 } } },
      "/products": { body: { id: "prod_2" } },
    });
    await provider.updateSubscription("sub_1", { ...change("renewal"), interval: "month", meta: { orderId: "ord_1", planId: "basic_month" } }, { now: 0, currentEnd: 0, changeEnd: 0 });
    const b = calls.at(-1)!.body;
    expect(calls.at(-1)!.url).toBe("https://api.stripe.com/v1/subscription_schedules/sub_sched_1");
    expect([b.get("phases[0][items][0][price]"), b.get("phases[0][end_date]"), b.get("phases[0][metadata][plan_id]"), b.get("phases[1][items][0][price_data][product]"), b.get("phases[1][metadata][plan_id]"), b.get("end_behavior")]).toEqual(["price_1", "200", "blue_month", "prod_2", "basic_month", "release"]);
  });
});

describe("stripe subscription events", () => {
  const invoice = (o: Record<string, unknown>) => ({
    id: "in_1", customer: "cus_1", billing_reason: "subscription_cycle", amount_paid: 799, amount_due: 799, currency: "usd",
    lines: { data: [{ amount: 799, period: { start: 1000, end: 2000 } }] }, ...o,
  });
  it("maps paid and failed invoices of both API shapes", () => {
    const old = stripeEventToPayment({ id: "e1", type: "invoice.paid", created: 5, data: { object: invoice({ subscription: "sub_1", subscription_details: { metadata: { order_id: "ord_1", plan_id: "blue_month" } } }) } }, { cardLast4: "4242" });
    expect(old).toEqual({
      kind: "invoice", eventId: "e1", status: "paid", subscriptionRef: "sub_1", customerRef: "cus_1", invoiceRef: "in_1", reason: "cycle", amountMinor: 799, currency: "USD",
      periodStart: 1_000_000, periodEnd: 2_000_000, meta: { orderId: "ord_1", planId: "blue_month" }, cardLast4: "4242", at: 5000,
    });
    const basil = stripeEventToPayment({ id: "e2", type: "invoice.payment_failed", data: { object: invoice({ parent: { subscription_details: { subscription: "sub_1", metadata: { plan_id: "blue_month" } } } }) } });
    expect(basil).toMatchObject({ status: "failed", subscriptionRef: "sub_1", meta: { planId: "blue_month" } });
    // A proration: the credit line does not shorten the billed period
    const update = stripeEventToPayment({ id: "e3", type: "invoice.paid", data: { object: invoice({ subscription: "sub_1", billing_reason: "subscription_update", lines: { data: [{ amount: -300, period: { start: 1500, end: 2000 } }, { amount: 600, period: { start: 1500, end: 2000 } }] } }) } });
    expect(update).toMatchObject({ reason: "update", periodStart: 1_500_000, periodEnd: 2_000_000 });
    expect(stripeEventToPayment({ id: "e4", type: "invoice.paid", data: { object: invoice({}) } })).toBeNull();
  });

  it("maps subscription updates and deletion; a subscription checkout waits for its invoice", () => {
    const s = (o: Record<string, unknown>) => ({ id: "sub_1", customer: "cus_1", status: "active", cancel_at_period_end: false, current_period_end: 3000, metadata: { plan_id: "basic_month" }, ...o });
    expect(stripeEventToPayment({ id: "e1", type: "customer.subscription.updated", created: 7, data: { object: s({ cancel_at_period_end: true }) } })).toEqual({
      kind: "subscription", eventId: "e1", subscriptionRef: "sub_1", customerRef: "cus_1", status: "active", cancelAtEnd: true, currentEnd: 3_000_000, meta: { orderId: undefined, planId: "basic_month" }, at: 7000,
    });
    expect(stripeEventToPayment({ id: "e2", type: "customer.subscription.updated", data: { object: s({ status: "unpaid", current_period_end: undefined, items: { data: [{ current_period_end: 4000 }] } }) } })).toMatchObject({ status: "past_due", currentEnd: 4_000_000 });
    expect(stripeEventToPayment({ id: "e3", type: "customer.subscription.deleted", data: { object: s({ status: "canceled" }) } })).toMatchObject({ status: "canceled" });
    expect(stripeEventToPayment({ id: "e4", type: "checkout.session.completed", data: { object: { mode: "subscription", payment_status: "paid", client_reference_id: "ord_1" } } })).toBeNull();
  });
});
