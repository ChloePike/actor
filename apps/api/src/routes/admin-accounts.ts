import { stream } from "hono/streaming";
import { AdminAccountQuery, SetAccountStatus, SetGoldCheck, type AdminAccountDetail, type LegacyPayoutsResult } from "@app/contracts";
import { AppError } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as auth from "@app/domain/auth";
import * as commerce from "@app/domain/commerce";
import * as creator from "@app/domain/creator";
import * as moderation from "@app/domain/moderation";
import { run } from "@app/db";
import { router } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { staffOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

export const adminAccountRoutes = router()
  .get("/accounts", async (c) => {
    staffOf(c);
    const f = query(c, AdminAccountQuery);
    return c.json(await accounts.adminSearch(c.get("ctx"), f, limitOf(c, 50, 100)));
  })
  .get("/accounts/export", async (c) => {
    staffOf(c);
    const { cursor: _, ...f } = query(c, AdminAccountQuery);
    const ctx = c.get("ctx");
    c.header("content-type", "text/csv; charset=utf-8");
    c.header("content-disposition", 'attachment; filename="accounts.csv"');
    return stream(
      c,
      async (s) => {
        for await (const chunk of accounts.accountsCsv(ctx, f, 50_000)) await s.write(chunk);
      },
      (e) => ctx.log.error("accounts export failed", { err: String(e) }),
    );
  })
  .get("/accounts/:id", async (c) => {
    staffOf(c);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const [a, points, cs, openReports] = await Promise.all([
      accounts.adminDetail(ctx, id),
      commerce.balance(ctx, id),
      creator.status(ctx, id),
      moderation.openReportCount(ctx, "account", id),
    ]);
    if (!a) throw new AppError("not_found");
    return c.json<AdminAccountDetail>({ ...a, points, creator: cs, openReports });
  })
  .put("/accounts/:id/verified", async (c) => {
    const me = staffOf(c);
    const { verified } = await body(c, SetGoldCheck);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const db = ctx.db.primary("core");
    const before = await accounts.adminDetail(ctx, id);
    if (!before) throw new AppError("not_found");
    await run(db, "UPDATE accounts SET verified = ? WHERE id = ?", verified, id);
    // Removing gold re-derives the blue check from the subscription
    if (!verified) await commerce.syncTier(ctx, id);
    await audit(db, me.id, "account.verified", id, { from: before.verified, to: verified });
    return c.body(null, 204);
  })
  .put("/accounts/:id/status", async (c) => {
    const me = staffOf(c);
    const { status, reason, note } = await body(c, SetAccountStatus);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const target = await accounts.adminDetail(ctx, id);
    if (!target) throw new AppError("not_found");
    if (id === me.id || (target.role && me.role !== "admin")) throw new AppError("forbidden");
    // Pending and deleted accounts keep their lifecycle state
    if (target.status !== "active" && target.status !== "suspended") throw new AppError("conflict");
    const db = ctx.db.primary("core");
    await run(db, "UPDATE accounts SET status = ?, updated_at = ? WHERE id = ?", status, ctx.now, id);
    if (status === "suspended") {
      const sids = await auth.revokeAllSessions(ctx, id);
      const hub = c.env.USER_HUB.getByName(id);
      await Promise.all(sids.map((sid) => hub.disconnectSession(sid)));
    }
    if (target.status !== status) await moderation.recordSuspension(ctx, me.id, id, status === "suspended", reason ?? "other", note?.trim() || null);
    await audit(db, me.id, "account.status", id, { from: target.status, to: status });
    return c.body(null, 204);
  })
  // One-off backfill of posts.author_private after migration content/0012 (idempotent; safe to run again)
  .post("/maintenance/post-privacy", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    await ctx.jobs.dispatch({ type: "posts.privacy_backfill" });
    await audit(ctx.db.primary("core"), me.id, "maintenance.post_privacy", "posts", null);
    return c.body(null, 202);
  })
  // One-off backfill of the account search index after migration content/0017 (idempotent; safe to run again)
  .post("/maintenance/account-search", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    await ctx.jobs.dispatch({ type: "search.accounts_backfill" });
    await audit(ctx.db.primary("core"), me.id, "maintenance.account_search", "accounts", null);
    return c.body(null, 202);
  })
  // One-off backfill of relationships.conversation_id (and the next night of pairs active in the last day) for pairs
  // with no Character reply since migration core/0014 (idempotent; safe to run again)
  .post("/maintenance/relationship-chats", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    await ctx.jobs.dispatch({ type: "memory.conversation_backfill" });
    await audit(ctx.db.primary("core"), me.id, "maintenance.relationship_chats", "relationships", null);
    return c.body(null, 202);
  })
  // One-off backfill of the short series-title search index after migration content/0018 (idempotent)
  .post("/maintenance/series-search", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    await ctx.jobs.dispatch({ type: "drama.search_backfill" });
    await audit(ctx.db.primary("core"), me.id, "maintenance.series_search", "series", null);
    return c.body(null, 202);
  })
  // One-off after migration commerce/0010: rejects payouts requested under Stripe Connect and returns their points
  .post("/maintenance/legacy-payouts", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    const result = await commerce.rejectLegacyPayouts(ctx);
    const core = ctx.db.primary("core");
    for (const id of result.rejected) await audit(core, me.id, "payout.reject_legacy", id, null);
    return c.json<LegacyPayoutsResult>(result);
  });
