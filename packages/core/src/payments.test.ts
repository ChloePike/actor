import { describe, expect, it } from "vitest";
import { hmacHex, stripeEventToPayment, stripeForm, stripePaymentProvider, verifyStripeSignature } from "./payments.ts";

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
    expect(stripeEventToPayment({ id: "e8", type: "charge.dispute.created", data: { object: dispute("needs_response") } }, "ord_1")?.status).toBe("disputed");
    expect(stripeEventToPayment({ id: "e9", type: "charge.dispute.closed", data: { object: dispute("lost") } }, "ord_1")?.status).toBe("dispute_lost");
    expect(stripeEventToPayment({ id: "e10", type: "charge.dispute.closed", data: { object: dispute("won") } }, "ord_1")?.status).toBe("dispute_won");
    expect(stripeEventToPayment({ id: "e12", type: "charge.dispute.closed", data: { object: dispute("warning_closed") } }, "ord_1")?.status).toBe("dispute_won");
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
});
