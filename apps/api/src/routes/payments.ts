import { AppError, sandboxSettle } from "@app/core";
import * as commerce from "@app/domain/commerce";
import { one } from "@app/db";
import { router } from "../lib/app.ts";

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
  .get("/sandbox/checkout", async (c) => {
    const ctx = c.get("ctx");
    if (ctx.payments.id !== "sandbox") throw new AppError("not_found");
    const url = new URL(c.req.url);
    const order = await one<{ amount_minor: number; currency: string }>(ctx.db.primary("commerce"), "SELECT amount_minor, currency FROM orders WHERE id = ?", url.searchParams.get("order") ?? "");
    if (!order) throw new AppError("not_found");
    const status = url.searchParams.get("outcome") === "failed" ? "failed" : "paid";
    const settled = await sandboxSettle(c.env.PAYMENT_WEBHOOK_SECRET, url, (orderId) => ({ kind: "order", eventId: `sbx_${orderId}_${status}`, orderId, status, amountMinor: order.amount_minor, currency: order.currency }));
    if (!settled) throw new AppError("bad_request");
    const evt = await ctx.payments.parseWebhook(settled.webhook);
    if (evt) await commerce.applyPaymentEvent(ctx, ctx.payments.id, evt);
    return c.redirect(settled.returnUrl, 303);
  });
