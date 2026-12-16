import { AppError, sandboxSettle, type PaymentEvent } from "@app/core";
import * as commerce from "@app/domain/commerce";
import { one } from "@app/db";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { viewerOf } from "../lib/guards.ts";
import { body } from "../lib/validate.ts";

export const paymentRoutes = router()
  .get("/catalog", async (c) => {
    c.header("cache-control", "public, max-age=15");
    return c.json(await commerce.catalog(c.get("ctx")));
  })
  // Provider webhook. A non-2xx answer makes the provider redeliver; application is idempotent.
  .post("/webhook/:provider", async (c) => {
    const ctx = c.get("ctx");
    if (c.req.param("provider") !== ctx.payments.id) throw new AppError("not_found");
    const evt = await ctx.payments.parseWebhook(c.req.raw);
    if (evt) await commerce.applyPaymentEvent(ctx, ctx.payments.id, evt);
    return c.body(null, 204);
  })
  // Sandbox stand-in for the provider's hosted checkout: settles at once (?outcome=failed to fail) and returns.
  // A membership checkout settles with the subscription's first invoice.
  .get("/sandbox/checkout", async (c) => {
    const ctx = c.get("ctx");
    if (ctx.payments.id !== "sandbox") throw new AppError("not_found");
    const url = new URL(c.req.url);
    const orderId = url.searchParams.get("order") ?? "";
    const order = await one<{ amount_minor: number; currency: string; membership_id: string | null }>(ctx.db.primary("commerce"), "SELECT amount_minor, currency, membership_id FROM orders WHERE id = ?", orderId);
    if (!order) throw new AppError("not_found");
    const status = url.searchParams.get("outcome") === "failed" ? "failed" : "paid";
    const invoice = status === "paid" && order.membership_id ? await commerce.sandboxFirstInvoice(ctx, orderId) : null;
    const event = (id: string): PaymentEvent => invoice ?? { kind: "order", eventId: `sbx_${id}_${status}`, orderId: id, status, amountMinor: order.amount_minor, currency: order.currency };
    const settled = await sandboxSettle(c.env.PAYMENT_WEBHOOK_SECRET, url, event);
    if (!settled) throw new AppError("bad_request");
    const evt = await ctx.payments.parseWebhook(settled.webhook);
    if (evt) await commerce.applyPaymentEvent(ctx, ctx.payments.id, evt);
    return c.redirect(settled.returnUrl, 303);
  })
  // Sandbox only: the next renewal of the viewer's membership, as the provider would bill it (local dev and e2e)
  .post("/sandbox/renew", async (c) => {
    const me = viewerOf(c);
    const { outcome } = await body(c, v.object({ outcome: v.optional(v.picklist(["paid", "failed"]), "paid") }));
    return c.json({ result: await commerce.simulateRenewal(c.get("ctx"), me.id, outcome) });
  });
