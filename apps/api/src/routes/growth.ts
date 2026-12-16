import { ANALYTICS_RANGES, ApplyCreator, CreateBoost, FileAppeal, PushSubscribe, PushUnsubscribe, QuietHours, type AccountStanding, type BoostSummary, type BoostView, type CreatorAnalytics, type CreatorRates, type CreatorView, type InviteView, type Page, type PenaltyView, type QuietHoursView } from "@app/contracts";
import { AppError } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as boost from "@app/domain/boost";
import * as creator from "@app/domain/creator";
import * as moderation from "@app/domain/moderation";
import * as push from "@app/domain/push";
import * as referrals from "@app/domain/referrals";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { limit, viewerOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

/** Boost, creator program and analytics, referrals, push subscriptions, quiet hours and the account's standing. */
export const growthRoutes = router()
  .post("/boosts", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CreateBoost);
    const ctx = c.get("ctx");
    return c.json((await boost.create(ctx, me.id, input, c.req.header("idempotency-key") ?? `${input.postId}:${ctx.now}`)) satisfies BoostView, 201);
  })
  .get("/boosts", async (c) => c.json((await boost.list(c.get("ctx"), viewerOf(c).id, c.req.query("cursor"), limitOf(c))) satisfies Page<BoostSummary>))
  .get("/boosts/:id", async (c) => c.json((await boost.view(c.get("ctx"), viewerOf(c).id, c.req.param("id"))) satisfies BoostView))
  .post("/boosts/:id/cancel", async (c) => c.json((await boost.cancel(c.get("ctx"), viewerOf(c).id, c.req.param("id"))) satisfies BoostView))
  .get("/me/creator", async (c) => c.json((await creator.view(c.get("ctx"), viewerOf(c).id)) satisfies CreatorView))
  .get("/me/creator/rates", async (c) => c.json((await creator.rates(c.get("ctx"), viewerOf(c).id)) satisfies CreatorRates))
  .post("/me/creator/apply", async (c) => {
    const { agreement } = await body(c, ApplyCreator);
    await creator.apply(c.get("ctx"), viewerOf(c).id, agreement);
    return c.body(null, 204);
  })
  // The dashboard of the account itself or of a Character it configures
  .get("/me/analytics", async (c) => {
    const me = viewerOf(c);
    const q = query(c, v.object({ account: v.optional(v.string()), days: v.optional(v.pipe(v.string(), v.transform(Number), v.picklist(ANALYTICS_RANGES)), "7") }));
    const ctx = c.get("ctx");
    const id = q.account ?? me.id;
    if (!(await accounts.canConfigure(ctx, me.id, id))) throw new AppError("forbidden");
    return c.json((await creator.analytics(ctx, id, q.days)) satisfies CreatorAnalytics);
  })
  .get("/me/invites", async (c) => c.json((await referrals.invites(c.get("ctx"), viewerOf(c).id, c.req.query("cursor"), limitOf(c))) satisfies InviteView))
  .put("/me/push", async (c) => {
    await push.subscribe(c.get("ctx"), viewerOf(c).id, await body(c, PushSubscribe));
    return c.body(null, 204);
  })
  .delete("/me/push", async (c) => {
    const { endpoint } = await body(c, PushUnsubscribe);
    await push.unsubscribe(c.get("ctx"), viewerOf(c).id, endpoint);
    return c.body(null, 204);
  })
  .get("/me/quiet-hours", async (c) => c.json((await push.quietHours(c.get("ctx"), viewerOf(c).id)) satisfies QuietHoursView))
  .put("/me/quiet-hours", async (c) => c.json((await push.setQuietHours(c.get("ctx"), viewerOf(c).id, await body(c, QuietHours))) satisfies QuietHoursView))
  .get("/me/standing", async (c) => c.json((await moderation.standing(c.get("ctx"), viewerOf(c).id, c.req.query("cursor"), limitOf(c))) satisfies AccountStanding & { next: string | null }))
  // One decision about the viewer or a Character they own (the id of its notice), and its appeal
  .get("/me/decisions/:id", async (c) => c.json((await moderation.decision(c.get("ctx"), viewerOf(c).id, c.req.param("id"))) satisfies PenaltyView))
  .post("/me/decisions/:id/appeal", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const { text } = await body(c, FileAppeal);
    return c.json((await moderation.fileAppeal(c.get("ctx"), me.id, c.req.param("id"), text)) satisfies PenaltyView, 201);
  });
