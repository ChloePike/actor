import { ApplyPenalty, SetCutOverride, type AdminBoostRow, type BoostStats, type CutOverrideView, type Page, type PenaltyView, type ReferralStats } from "@app/contracts";
import { AppError } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as boost from "@app/domain/boost";
import * as commerce from "@app/domain/commerce";
import * as moderation from "@app/domain/moderation";
import * as referrals from "@app/domain/referrals";
import { router } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { staffOf } from "../lib/guards.ts";
import { body, limitOf } from "../lib/validate.ts";

/** Admin: boost orders, cut overrides, account penalties. Unit prices and rules are plain config keys (/admin/config). */
export const adminGrowthRoutes = router()
  .get("/boosts", async (c) => {
    staffOf(c);
    return c.json((await boost.adminList(c.get("ctx"), c.req.query("active") === "1", c.req.query("cursor"), limitOf(c, 50, 100))) satisfies Page<AdminBoostRow>);
  })
  .get("/boosts/stats", async (c) => {
    staffOf(c);
    return c.json((await boost.adminStats(c.get("ctx"))) satisfies BoostStats);
  })
  // Staff stop a running boost; the buyer gets the unserved part back as for a cancel
  .post("/boosts/:id/stop", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    await boost.adminStop(ctx, c.req.param("id"));
    await audit(ctx.db.primary("core"), me.id, "boost.stop", c.req.param("id"), null);
    return c.body(null, 204);
  })
  .get("/cuts", async (c) => {
    staffOf(c);
    return c.json((await commerce.cutOverrides(c.get("ctx"), c.req.query("account") ?? null, c.req.query("cursor"), limitOf(c, 50, 100))) satisfies Page<CutOverrideView>);
  })
  .put("/accounts/:id/cuts", async (c) => {
    const me = staffOf(c);
    const input = await body(c, SetCutOverride);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    if (!(await accounts.adminDetail(ctx, id))) throw new AppError("not_found");
    await commerce.setCutOverride(ctx, me.id, id, input.category, input.pct, input.note ?? null, input.expiresAt ?? null);
    await audit(ctx.db.primary("core"), me.id, "account.cut", id, input);
    return c.body(null, 204);
  })
  .get("/referrals/stats", async (c) => {
    staffOf(c);
    return c.json((await referrals.adminStats(c.get("ctx"))) satisfies ReferralStats);
  })
  .get("/accounts/:id/penalties", async (c) => {
    staffOf(c);
    return c.json((await moderation.standing(c.get("ctx"), c.req.param("id"), c.req.query("cursor"), limitOf(c, 50, 100))) satisfies { restrictedUntil: number | null; items: PenaltyView[]; next: string | null });
  })
  .post("/accounts/:id/penalties", async (c) => {
    const me = staffOf(c);
    const input = await body(c, ApplyPenalty);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const target = await accounts.adminDetail(ctx, id);
    if (!target) throw new AppError("not_found");
    if (id === me.id || (target.role && me.role !== "admin")) throw new AppError("forbidden");
    const r = await moderation.penalize(ctx, me.id, id, input);
    await audit(ctx.db.primary("core"), me.id, `account.${input.kind}`, id, input);
    return c.json(r);
  });
