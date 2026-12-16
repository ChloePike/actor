import { AdminOrderQuery, DecideCreator, PayoutAction, PlanInput, validPayoutNetworks, SetConfig, SuspendCreator, type AdminOrderView, type AdminPayoutView, type ConfigEntry, type ConfigSaved, type CreatorApplication, type CreatorMember, type OrderStats, type Page, type PayoutStats, type StaffRole } from "@app/contracts";
import { stream } from "hono/streaming";
import { AppError } from "@app/core";
import * as accounts from "@app/domain/accounts";
import { deleteConfig, setConfig } from "@app/domain/config";
import * as commerce from "@app/domain/commerce";
import * as creator from "@app/domain/creator";
import * as recommend from "@app/domain/recommend";
import { many, one } from "@app/db";
import * as v from "valibot";
import type { Context } from "hono";
import { router, type AppEnv } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { staffOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

async function setCreatorSuspended(c: Context<AppEnv>, suspended: boolean) {
  const me = staffOf(c);
  const { reason } = await body(c, SuspendCreator);
  const ctx = c.get("ctx");
  const id = c.req.param("id")!;
  if (await creator.setSuspended(ctx, me.id, id, suspended, reason)) await audit(ctx.db.primary("core"), me.id, suspended ? "creator.suspend" : "creator.reinstate", id, reason);
  return c.body(null, 204);
}

/** staff.* keys (the 2FA requirement) are an admin decision, not one for the config role */
function adminOnlyKey(role: StaffRole, key: string) {
  if (key.startsWith("staff.") && role !== "admin") throw new AppError("forbidden");
}

/** Config, creator program and commerce. Accounts, moderation and OIDC clients live in admin-*.ts. */

export const adminRoutes = router()
  .get("/config", async (c) => {
    staffOf(c);
    const rows = await many<{ key: string; value: string; updated_at: number; updated_by: string | null }>(c.get("ctx").db.primary("core"), "SELECT key, value, updated_at, updated_by FROM config ORDER BY key");
    return c.json({ items: rows.map((r): ConfigEntry => ({ key: r.key, value: r.value, updatedAt: r.updated_at, updatedBy: r.updated_by })) });
  })
  .put("/config/:key", async (c) => {
    const me = staffOf(c);
    adminOnlyKey(me.role, c.req.param("key"));
    const { value } = await body(c, SetConfig);
    if (c.req.param("key") === "payout.crypto.networks" && !validPayoutNetworks(value)) throw new AppError("bad_request");
    const ctx = c.get("ctx");
    const db = ctx.db.primary("core");
    const before = await one<{ value: string }>(db, "SELECT value FROM config WHERE key = ?", c.req.param("key"));
    const version = await setConfig(db, c.req.param("key"), value, me.id, ctx.now);
    ctx.config.invalidate();
    await audit(db, me.id, "config.set", c.req.param("key"), { from: before ? (JSON.parse(before.value) as unknown) : null, to: value });
    // Other isolates revalidate within the ConfigCache TTL; clients refetch /api/v1/config on focus and every few minutes.
    return c.json({ version });
  })
  // When any of these keys (no keys: any key) last changed and by whom (audit log), for a page's "saved" line
  .get("/config/saved", async (c) => {
    staffOf(c);
    const keys = (c.req.query("keys") ?? "").split(",").filter(Boolean).slice(0, 50);
    return c.json({ saved: await accounts.configSaved(c.get("ctx"), keys) } satisfies { saved: ConfigSaved | null });
  })
  .delete("/config/:key", async (c) => {
    const me = staffOf(c);
    adminOnlyKey(me.role, c.req.param("key"));
    const db = c.get("ctx").db.primary("core");
    await deleteConfig(db, c.req.param("key"));
    c.get("ctx").config.invalidate();
    await audit(db, me.id, "config.delete", c.req.param("key"), null);
    return c.body(null, 204);
  })
  // Recommendation index backfill, a page per call; repeat with `next` until it is null.
  .post("/recommend/reindex/:subject{post|series}", async (c) => {
    staffOf(c);
    return c.json(await recommend.reindexPage(c.get("ctx"), c.req.param("subject") as "post" | "series", c.req.query("cursor"), 500));
  })
  .get("/creator-applications", async (c) => {
    staffOf(c);
    const ctx = c.get("ctx");
    const rows = await many<{ account_id: string; applied_at: number }>(ctx.db.get("core"), "SELECT account_id, applied_at FROM creator_program WHERE status = 'applied' ORDER BY applied_at LIMIT ?", limitOf(c, 50, 100));
    const names = await accounts.usernames(ctx, rows.map((r) => r.account_id));
    return c.json({ items: rows.map((r): CreatorApplication => ({ accountId: r.account_id, username: names.get(r.account_id) ?? null, appliedAt: r.applied_at })) });
  })
  .post("/creator-applications/:id", async (c) => {
    const me = staffOf(c);
    const { approve, note } = await body(c, DecideCreator);
    await creator.decide(c.get("ctx"), me.id, c.req.param("id"), approve, note);
    return c.body(null, 204);
  })
  .get("/creators", async (c) => {
    staffOf(c);
    const { status, cursor } = query(c, v.object({ status: v.optional(v.picklist(["approved", "suspended"]), "approved"), cursor: v.optional(v.string()) }));
    const ctx = c.get("ctx");
    const page = await creator.members(ctx, status, cursor, limitOf(c, 50, 100));
    const names = await accounts.usernames(ctx, page.items.map((m) => m.accountId));
    return c.json({ items: page.items.map((m): CreatorMember => ({ ...m, username: names.get(m.accountId) ?? null })), next: page.next } satisfies Page<CreatorMember>);
  })
  // Remove a member from the program, or reinstate one; the reason is kept in the audit log
  .post("/creators/:id/suspend", (c) => setCreatorSuspended(c, true))
  .post("/creators/:id/reinstate", (c) => setCreatorSuspended(c, false))
  .get("/payouts", async (c) => {
    staffOf(c);
    const { status } = query(c, v.object({ status: v.optional(v.picklist(["requested", "approved", "processing", "sent", "rejected", "failed"]), "requested") }));
    const ctx = c.get("ctx");
    const rows = await commerce.payoutQueue(ctx, status, c.req.query("after") ?? null, limitOf(c, 50, 200));
    const names = await accounts.usernames(ctx, rows.map((p) => p.accountId));
    return c.json({ items: rows.map((p): AdminPayoutView => ({ ...p, username: names.get(p.accountId) ?? null })) });
  })
  .post("/payouts/:id", async (c) => {
    const me = staffOf(c);
    const { action, note, txHash } = await body(c, PayoutAction);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    // sent records the transaction staff sent from the treasury; failed returns the points
    if (action === "approve" || action === "reject") await commerce.reviewPayout(ctx, id, action === "approve", note ?? null);
    else if (action === "failed") await commerce.failPayout(ctx, id, note ?? null);
    else if (txHash) await commerce.markSent(ctx, id, txHash, note ?? null);
    else throw new AppError("tx_hash_invalid");
    await audit(ctx.db.primary("core"), me.id, `payout.${action}`, id, txHash ? { txHash, note: note ?? null } : (note ?? null));
    return c.body(null, 204);
  })
  .get("/orders", async (c) => {
    staffOf(c);
    const ctx = c.get("ctx");
    const f = query(c, AdminOrderQuery);
    const rows = await commerce.adminOrders(ctx, { accountId: f.account || undefined, kind: f.kind, status: f.status, before: f.before }, limitOf(c, 50, 200));
    const names = await accounts.usernames(ctx, rows.map((o) => o.accountId));
    return c.json({ items: rows.map((o): AdminOrderView => ({ ...o, username: names.get(o.accountId) ?? null })) });
  })
  .get("/orders/export", (c) => {
    staffOf(c);
    const f = query(c, AdminOrderQuery);
    const ctx = c.get("ctx");
    c.header("content-type", "text/csv; charset=utf-8");
    c.header("content-disposition", 'attachment; filename="orders.csv"');
    return stream(
      c,
      async (s) => {
        for await (const chunk of commerce.ordersCsv(ctx, { accountId: f.account || undefined, kind: f.kind, status: f.status }, 50_000)) await s.write(chunk);
      },
      (e) => ctx.log.error("orders export failed", { err: String(e) }),
    );
  })
  .get("/orders/stats", async (c) => {
    staffOf(c);
    return c.json((await commerce.orderStats(c.get("ctx"))) satisfies OrderStats);
  })
  .get("/payouts/stats", async (c) => {
    staffOf(c);
    return c.json((await commerce.payoutStats(c.get("ctx"))) satisfies PayoutStats);
  })
  // Full refund through the provider; the order is revoked when the provider confirms (webhook, or at once in the sandbox).
  // A membership charge also stops the membership's renewals, audited like the staff stop.
  .post("/orders/:id/refund", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const { stoppedMembership } = await commerce.requestRefund(ctx, id);
    if (stoppedMembership) await audit(ctx.db.primary("core"), me.id, "membership.cancel", stoppedMembership, { refund: id });
    await audit(ctx.db.primary("core"), me.id, "order.refund", id, null);
    return c.body(null, 204);
  })
  .get("/plans", async (c) => {
    staffOf(c);
    return c.json({ items: await commerce.adminPlans(c.get("ctx")) });
  })
  .put("/plans/:id", async (c) => {
    const me = staffOf(c);
    const plan = await body(c, PlanInput);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const before = (await commerce.adminPlans(ctx)).find((p) => p.id === id) ?? null;
    await commerce.savePlan(ctx, id, plan);
    await audit(ctx.db.primary("core"), me.id, "plan.set", id, { from: before, to: plan });
    return c.body(null, 204);
  });
