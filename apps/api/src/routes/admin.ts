import { DecideCreator, PayoutAction, PlanInput, SetConfig, type AdminOrderView, type AdminPayoutView, type ConfigEntry, type CreatorApplication } from "@app/contracts";
import * as accounts from "@app/domain/accounts";
import { deleteConfig, setConfig } from "@app/domain/config";
import * as commerce from "@app/domain/commerce";
import * as creator from "@app/domain/creator";
import * as recommend from "@app/domain/recommend";
import { many, one } from "@app/db";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { adminOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

/** Config, creator program and commerce. Accounts, moderation and OIDC clients live in admin-*.ts. */

export const adminRoutes = router()
  .get("/config", async (c) => {
    adminOf(c);
    const rows = await many<{ key: string; value: string; updated_at: number; updated_by: string | null }>(c.get("ctx").db.primary("core"), "SELECT key, value, updated_at, updated_by FROM config ORDER BY key");
    return c.json({ items: rows.map((r): ConfigEntry => ({ key: r.key, value: r.value, updatedAt: r.updated_at, updatedBy: r.updated_by })) });
  })
  .put("/config/:key", async (c) => {
    const me = adminOf(c);
    const { value } = await body(c, SetConfig);
    const ctx = c.get("ctx");
    const db = ctx.db.primary("core");
    const before = await one<{ value: string }>(db, "SELECT value FROM config WHERE key = ?", c.req.param("key"));
    const version = await setConfig(db, c.req.param("key"), value, me.id, ctx.now);
    ctx.config.invalidate();
    await audit(db, me.id, "config.set", c.req.param("key"), { from: before ? (JSON.parse(before.value) as unknown) : null, to: value });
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
  .get("/creator-applications", async (c) => {
    adminOf(c);
    const ctx = c.get("ctx");
    const rows = await many<{ account_id: string; applied_at: number }>(ctx.db.get("core"), "SELECT account_id, applied_at FROM creator_program WHERE status = 'applied' ORDER BY applied_at LIMIT ?", limitOf(c, 50, 100));
    const names = await accounts.usernames(ctx, rows.map((r) => r.account_id));
    return c.json({ items: rows.map((r): CreatorApplication => ({ accountId: r.account_id, username: names.get(r.account_id) ?? null, appliedAt: r.applied_at })) });
  })
  .post("/creator-applications/:id", async (c) => {
    const me = adminOf(c);
    const { approve, note } = await body(c, DecideCreator);
    await creator.decide(c.get("ctx"), me.id, c.req.param("id"), approve, note);
    return c.body(null, 204);
  })
  .get("/payouts", async (c) => {
    adminOf(c);
    const { status } = query(c, v.object({ status: v.optional(v.picklist(["requested", "approved", "processing", "paid", "rejected", "failed"]), "requested") }));
    const ctx = c.get("ctx");
    const rows = await commerce.payoutQueue(ctx, status, c.req.query("after") ?? null, limitOf(c, 50, 200));
    const names = await accounts.usernames(ctx, rows.map((p) => p.accountId));
    return c.json({ items: rows.map((p): AdminPayoutView => ({ ...p, username: names.get(p.accountId) ?? null })) });
  })
  .post("/payouts/:id", async (c) => {
    const me = adminOf(c);
    const { action, note } = await body(c, PayoutAction);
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
    const ctx = c.get("ctx");
    const rows = await commerce.adminOrders(ctx, { accountId: c.req.query("account"), before: c.req.query("before") }, limitOf(c, 50, 200));
    const names = await accounts.usernames(ctx, rows.map((o) => o.accountId));
    return c.json({ items: rows.map((o): AdminOrderView => ({ ...o, username: names.get(o.accountId) ?? null })) });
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
    return c.json({ items: await commerce.adminPlans(c.get("ctx")) });
  })
  .put("/plans/:id", async (c) => {
    const me = adminOf(c);
    const plan = await body(c, PlanInput);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const before = (await commerce.adminPlans(ctx)).find((p) => p.id === id) ?? null;
    await commerce.savePlan(ctx, id, plan);
    await audit(ctx.db.primary("core"), me.id, "plan.set", id, { from: before, to: plan });
    return c.body(null, 204);
  });
