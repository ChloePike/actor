import { newId } from "@app/core";
import { deleteConfig, setConfig } from "@app/domain/config";
import * as commerce from "@app/domain/commerce";
import * as creator from "@app/domain/creator";
import * as moderation from "@app/domain/moderation";
import * as recommend from "@app/domain/recommend";
import { many, run } from "@app/db";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { adminOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

async function audit(db: D1DatabaseSession, actorId: string, action: string, target: string, detail: unknown) {
  await run(db, "INSERT INTO audit_log (id, actor_id, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId(), actorId, action, target, JSON.stringify(detail), Date.now());
}

export const adminRoutes = router()
  .get("/config", async (c) => {
    adminOf(c);
    return c.json({ items: await many(c.get("ctx").db.primary("core"), "SELECT key, value, updated_at, updated_by FROM config ORDER BY key") });
  })
  .put("/config/:key", async (c) => {
    const me = adminOf(c);
    const { value } = await body(c, v.object({ value: v.unknown() }));
    const ctx = c.get("ctx");
    const db = ctx.db.primary("core");
    const version = await setConfig(db, c.req.param("key"), value, me.id, ctx.now);
    ctx.config.invalidate();
    await audit(db, me.id, "config.set", c.req.param("key"), value);
    // Other isolates revalidate within the ConfigCache TTL; clients refetch /api/v1/config on focus and every few minutes.
    return c.json({ version });
  })
  .delete("/config/:key", async (c) => {
    const me = adminOf(c);
    const db = c.get("ctx").db.primary("core");
    await deleteConfig(db, c.req.param("key"));
    c.get("ctx").config.invalidate();
    await audit(db, me.id, "config.delete", c.req.param("key"), null);
    return c.body(null, 204);
  })
  // Recommendation index backfill, a page per call; repeat with `next` until it is null.
  .post("/recommend/reindex/:subject{post|series}", async (c) => {
    adminOf(c);
    return c.json(await recommend.reindexPage(c.get("ctx"), c.req.param("subject") as "post" | "series", c.req.query("cursor"), 500));
  })
  .put("/accounts/:id/verified", async (c) => {
    const me = adminOf(c);
    // Only the gold check is set by hand; the blue check follows the subscription (re-derived on revoke)
    const { verified } = await body(c, v.object({ verified: v.nullable(v.literal("gold")) }));
    const ctx = c.get("ctx");
    const db = ctx.db.primary("core");
    await run(db, "UPDATE accounts SET verified = ? WHERE id = ?", verified, c.req.param("id"));
    if (!verified) await commerce.syncTier(ctx, c.req.param("id"));
    await audit(db, me.id, "account.verified", c.req.param("id"), verified);
    return c.body(null, 204);
  })
  .put("/accounts/:id/status", async (c) => {
    const me = adminOf(c, "moderator");
    const { status } = await body(c, v.object({ status: v.picklist(["active", "suspended"]) }));
    const db = c.get("ctx").db.primary("core");
    await run(db, "UPDATE accounts SET status = ? WHERE id = ?", status, c.req.param("id"));
    await audit(db, me.id, "account.status", c.req.param("id"), status);
    return c.body(null, 204);
  })
  .get("/creator-applications", async (c) => {
    adminOf(c);
    return c.json({ items: await many(c.get("ctx").db.get("core"), "SELECT account_id, status, applied_at FROM creator_program WHERE status = 'applied' ORDER BY applied_at LIMIT ?", limitOf(c, 50, 200)) });
  })
  .post("/creator-applications/:id", async (c) => {
    const me = adminOf(c);
    const { approve, note } = await body(c, v.object({ approve: v.boolean(), note: v.optional(v.string()) }));
    await creator.decide(c.get("ctx"), me.id, c.req.param("id"), approve, note);
    return c.body(null, 204);
  })
  .get("/payouts", async (c) => {
    adminOf(c);
    const { status } = query(c, v.object({ status: v.optional(v.picklist(["requested", "approved", "processing", "paid", "rejected", "failed"]), "requested") }));
    return c.json({ items: await commerce.payoutQueue(c.get("ctx"), status, c.req.query("after") ?? null, limitOf(c, 50, 200)) });
  })
  .post("/payouts/:id", async (c) => {
    const me = adminOf(c);
    const { action, note } = await body(c, v.object({ action: v.picklist(["approve", "reject", "paid", "failed"]), note: v.optional(v.pipe(v.string(), v.maxLength(500))) }));
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    // paid / failed settle a transfer the provider never reported back on
    if (action === "approve" || action === "reject") await commerce.reviewPayout(ctx, id, action === "approve", note ?? null);
    else await commerce.settlePayout(ctx, id, action, note ?? null);
    await audit(ctx.db.primary("core"), me.id, `payout.${action}`, id, note ?? null);
    return c.body(null, 204);
  })
  .get("/orders", async (c) => {
    adminOf(c);
    const account = c.req.query("account");
    const before = c.req.query("before");
    const where = [account ? "account_id = ?" : null, before ? "id < ?" : null].filter(Boolean).join(" AND ");
    const params = [account, before].filter((x): x is string => !!x);
    return c.json({ items: await many(c.get("ctx").db.get("commerce"), `SELECT * FROM orders ${where ? `WHERE ${where}` : ""} ORDER BY id DESC LIMIT ?`, ...params, limitOf(c, 50, 200)) });
  })
  // Full refund through the provider; the order is revoked when the provider confirms (webhook, or at once in the sandbox)
  .post("/orders/:id/refund", async (c) => {
    const me = adminOf(c);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    await commerce.requestRefund(ctx, id);
    await audit(ctx.db.primary("core"), me.id, "order.refund", id, null);
    return c.body(null, 204);
  })
  .get("/plans", async (c) => {
    adminOf(c);
    return c.json({ items: await many(c.get("ctx").db.primary("commerce"), "SELECT * FROM plans ORDER BY tier, period_days") });
  })
  .put("/plans/:id", async (c) => {
    const me = adminOf(c);
    const plan = await body(c, v.object({
      tier: v.pipe(v.number(), v.integer(), v.minValue(1)),
      period: v.picklist(["month", "year"]),
      periodDays: v.pipe(v.number(), v.integer(), v.minValue(1)),
      priceMinor: v.pipe(v.number(), v.integer(), v.minValue(1)),
      currency: v.pipe(v.string(), v.length(3), v.toUpperCase()),
      active: v.boolean(),
    }));
    const ctx = c.get("ctx");
    await run(
      ctx.db.primary("commerce"),
      `INSERT INTO plans (id, tier, period, period_days, price_minor, currency, active) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET tier = excluded.tier, period = excluded.period, period_days = excluded.period_days, price_minor = excluded.price_minor, currency = excluded.currency, active = excluded.active`,
      c.req.param("id"), plan.tier, plan.period, plan.periodDays, plan.priceMinor, plan.currency, plan.active ? 1 : 0,
    );
    await audit(ctx.db.primary("core"), me.id, "plan.set", c.req.param("id"), plan);
    return c.body(null, 204);
  })
  .get("/reports", async (c) => {
    adminOf(c, "moderator");
    return c.json({ items: await moderation.openReports(c.get("ctx"), c.req.query("after") ?? null, limitOf(c, 50, 200)) });
  })
  .get("/moderation/blocks", async (c) => {
    adminOf(c, "moderator");
    return c.json(await moderation.blocks(c.get("ctx"), c.req.query("cursor"), limitOf(c, 50, 200)));
  })
  .post("/reports/:id", async (c) => {
    adminOf(c, "moderator");
    const { action } = await body(c, v.object({ action: v.picklist(["actioned", "dismissed"]) }));
    await moderation.resolve(c.get("ctx"), c.req.param("id"), action);
    return c.body(null, 204);
  });
