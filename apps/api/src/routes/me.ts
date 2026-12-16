import { ChangeMembership, ContentPrefsPatch, CreateOrder, DataExportRequest, InviteMember, LinkGoogle, MessagingPrivacyPatch, NotificationPrefsPatch, RequestPayout, SetInterests, SetPayoutMethod, type DataExportView, type EarningsSummary, type ExportDownloadView, type LedgerEntry, type MembershipUsage, type MembershipView, type MessagingPrivacy, type OrderView, type NotificationView, type Page, type PayoutList, type PayoutQuote, type PayoutSource, type PendingPostEntry, type TipTarget } from "@app/contracts";
import { AppError, EXPORT_URL_TTL_SEC, exportExpired, exportPath, isExportId, signExport } from "@app/core";
import * as v from "valibot";
import * as accounts from "@app/domain/accounts";
import * as auth from "@app/domain/auth";
import * as characters from "@app/domain/characters";
import * as chat from "@app/domain/chat";
import * as graph from "@app/domain/graph";
import * as commerce from "@app/domain/commerce";
import * as creator from "@app/domain/creator";
import * as drama from "@app/domain/drama";
import * as media from "@app/domain/media";
import * as moderation from "@app/domain/moderation";
import * as posts from "@app/domain/posts";
import * as stories from "@app/domain/stories";
import { many, run } from "@app/db";
import { createT, resolveLocale, type MessageKey } from "@app/i18n";
import { router } from "../lib/app.ts";
import { limit, viewerOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

/** Notices whose subject is a post, shown with its thumbnail */
const POST_KINDS = new Set(["like", "reply", "mention", "repost", "comment_like", "new_post", "character_posted", "queue_pending"]);
/** Notices from a new follower, shown with a follow-back button */
const FOLLOW_KINDS = new Set(["follow", "follow_accepted"]);

/** Notices of a decision on the account; their subject is the decision (account_penalties) id */
const DECISION_KINDS = new Set(["penalty_warn", "penalty_restrict", "penalty_suspend", "content_removed"]);

export const meRoutes = router()
  // Posts published through the queue that are unwritten, just written or failed (the web only needs them for a couple of minutes)
  .get("/pending-posts", async (c) => {
    const me = viewerOf(c);
    const items = (await c.get("ctx").realtime.pendingPosts?.list(me.id)) ?? [];
    return c.json({ items } satisfies { items: PendingPostEntry[] });
  })
  .get("/notifications", async (c) => {
    const me = viewerOf(c);
    const items = await c.env.USER_HUB.getByName(me.id).notifications(c.req.query("before") ?? null, limitOf(c, 30, 100));
    const ctx = c.get("ctx");
    const followers = [...new Set(items.filter((i) => FOLLOW_KINDS.has(i.kind)).map((i) => i.actor_id))];
    const [actors, decisions, thumbs, following] = await Promise.all([
      accounts.summaries(ctx, items.map((i) => i.actor_id)),
      moderation.decisionSummaries(ctx, items.filter((i) => DECISION_KINDS.has(i.kind)).map((i) => i.subject_id)),
      posts.thumbnails(ctx, [...new Set(items.filter((i) => POST_KINDS.has(i.kind)).map((i) => i.subject_id))]),
      graph.followStates(ctx, me.id, followers),
    ]);
    return c.json({
      items: items.map((i): NotificationView => {
        const decision = DECISION_KINDS.has(i.kind) ? decisions.get(i.subject_id) : undefined;
        const thumb = POST_KINDS.has(i.kind) ? thumbs.get(i.subject_id) : undefined;
        const followState = FOLLOW_KINDS.has(i.kind) ? following.get(i.actor_id) : undefined;
        return {
          id: i.id,
          kind: i.kind,
          actor: actors.get(i.actor_id) ?? null,
          subjectId: i.subject_id,
          createdAt: i.created_at,
          read: !!i.read,
          ...(decision ? { decision } : {}),
          ...(thumb ? { thumb } : {}),
          ...(followState ? { followState } : {}),
          ...(i.n > 1 && accounts.notificationGroupsPeople(i.kind) ? { others: i.n - 1 } : {}),
          ...(i.n > 1 ? { count: i.n } : {}),
        };
      }),
    });
  })
  .get("/notification-prefs", async (c) => c.json(await accounts.notificationPrefs(c.get("ctx"), viewerOf(c).id)))
  .put("/notification-prefs", async (c) => {
    const me = viewerOf(c);
    const mask = await accounts.updateNotificationPrefs(c.get("ctx"), me.id, await body(c, NotificationPrefsPatch));
    await c.env.USER_HUB.getByName(me.id).setNotificationPrefs(mask);
    return c.json(accounts.prefsFromMask(mask));
  })
  .post("/notifications/read", async (c) => {
    await c.env.USER_HUB.getByName(viewerOf(c).id).markNotificationsRead();
    return c.body(null, 204);
  })
  .get("/blocks", async (c) => {
    const { kind } = query(c, v.object({ kind: v.optional(v.picklist(["block", "mute"]), "block") }));
    return c.json(await graph.blocked(c.get("ctx"), viewerOf(c).id, kind, c.req.query("cursor"), limitOf(c)));
  })
  .get("/sessions", async (c) => c.json(await auth.sessions(c.get("ctx"), viewerOf(c).id, c.get("sessionId"), c.req.query("cursor"), limitOf(c))))
  // Revoking stops the refresh token at once; the device's access token lapses within ACCESS_TTL_SEC.
  .delete("/sessions/:id", async (c) => {
    const me = viewerOf(c);
    const sid = c.req.param("id");
    if (await auth.revokeSession(c.get("ctx"), me.id, sid)) await c.env.USER_HUB.getByName(me.id).disconnectSession(sid);
    return c.body(null, 204);
  })
  .post("/sessions/revoke-others", async (c) => {
    const me = viewerOf(c);
    const current = c.get("sessionId");
    if (!current) throw new AppError("unauthorized");
    const revoked = await auth.revokeOtherSessions(c.get("ctx"), me.id, current);
    const hub = c.env.USER_HUB.getByName(me.id);
    await Promise.all(revoked.map((sid) => hub.disconnectSession(sid)));
    return c.body(null, 204);
  })
  .get("/points", async (c) => {
    const ctx = c.get("ctx");
    const me = viewerOf(c);
    await commerce.grantFreeMonthly(ctx, me.id);
    return c.json(await commerce.balance(ctx, me.id));
  })
  .get("/points/ledger", async (c) => {
    const direction = c.req.query("direction");
    const page = await commerce.ledger(
      c.get("ctx"),
      viewerOf(c).id,
      { before: c.req.query("cursor") ?? c.req.query("before"), direction: direction === "in" || direction === "out" ? direction : undefined },
      limitOf(c),
    );
    return c.json(page satisfies Page<LedgerEntry>);
  })
  .get("/earnings", async (c) => {
    const from = Number(c.req.query("from")) || 0;
    const to = Number(c.req.query("to")) || c.get("ctx").now + 60_000;
    return c.json((await commerce.earningsSummary(c.get("ctx"), viewerOf(c).id, from, to)) satisfies EarningsSummary);
  })
  // A tip notification names the tip; this says what to open: the tipped Story, episode or post, or the tipper.
  .get("/tips/:id/target", async (c) => {
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const tip = await commerce.receivedTip(ctx, me.id, c.req.param("id"));
    const s = tip.subject;
    if (s?.type === "episode") return c.json({ kind: "episode", ...(await drama.episodeTarget(ctx, s.id)) } satisfies TipTarget);
    if (s?.type === "post") return c.json({ kind: "post", postId: s.id } satisfies TipTarget);
    // Story tips go to the Story's author, which is the recipient.
    const who = s?.type === "story" ? me.id : tip.fromId;
    const username = (await accounts.usernames(ctx, [who])).get(who);
    if (!username) throw new AppError("not_found");
    return c.json((s?.type === "story" ? { kind: "story", storyId: s.id, username } : { kind: "account", username }) satisfies TipTarget);
  })
  .post("/tips", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, v.object({ to: v.string(), points: v.pipe(v.number(), v.integer(), v.minValue(1)), subjectType: v.optional(v.string()), subjectId: v.optional(v.string()), note: v.optional(v.pipe(v.string(), v.maxLength(140))) }));
    const ctx = c.get("ctx");
    await creator.requireCreator(ctx, input.to);
    const id = await commerce.tip(ctx, me.id, input.to, input.points, input.subjectType && input.subjectId ? { type: input.subjectType, id: input.subjectId } : null, input.note ?? null, c.req.header("idempotency-key") ?? `${me.id}:${ctx.now}`);
    return c.json({ id }, 201);
  })
  .post("/orders", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, CreateOrder);
    const back = input.item.kind === "points" ? "/points" : input.item.kind === "character_slot" ? "/studio/slots" : "/membership";
    return c.json(
      await commerce.createOrder(c.get("ctx"), me.id, input.item, {
        returnUrl: (id) => `${c.env.PUBLIC_ORIGIN}${back}?order=${id}`,
        describe: describeOrder(input.locale),
      }),
      201,
    );
  })
  // The auto-renewing membership: cancel at the end of the paid time, resume, change the plan, billing portal
  .get("/subscription", async (c) => c.json({ membership: (await commerce.membershipOf(c.get("ctx"), viewerOf(c).id)) satisfies MembershipView | null }))
  .patch("/subscription", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, ChangeMembership);
    const ctx = c.get("ctx");
    await limit(c, c.env.RL_WRITE);
    if ("cancelAtEnd" in input) await commerce.setCancelAtEnd(ctx, me.id, input.cancelAtEnd);
    else await commerce.changePlan(ctx, me.id, input.planId, describeOrder(input.locale));
    return c.json({ membership: (await commerce.membershipOf(ctx, me.id)) satisfies MembershipView | null });
  })
  .post("/subscription/portal", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    return c.json({ url: await commerce.billingPortal(c.get("ctx"), me.id, `${c.env.PUBLIC_ORIGIN}/membership`) });
  })
  // Extra Character slots: bought with points (renewed monthly from the balance) or for good with a paid order (POST /orders)
  .get("/character-slots", async (c) => c.json(await characters.slotsOf(c.get("ctx"), viewerOf(c).id)))
  .post("/character-slots", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    return c.json({ id: await characters.buyWithPoints(c.get("ctx"), me.id) }, 201);
  })
  .patch("/character-slots/:id", async (c) => {
    const { renew } = await body(c, v.object({ renew: v.boolean() }));
    await characters.setRenewal(c.get("ctx"), viewerOf(c).id, c.req.param("id"), renew);
    return c.body(null, 204);
  })
  .get("/orders/:id", async (c) => c.json(await commerce.getOrder(c.get("ctx"), viewerOf(c).id, c.req.param("id"))))
  .get("/orders", async (c) => c.json((await commerce.ordersOf(c.get("ctx"), viewerOf(c).id, c.req.query("cursor"), limitOf(c))) satisfies Page<OrderView>))
  .get("/membership/usage", async (c) => {
    const ctx = c.get("ctx");
    const me = viewerOf(c);
    const now = new Date(ctx.now);
    const [slots, quota, grantedPoints] = await Promise.all([
      characters.slotsOf(ctx, me.id),
      stories.quota(ctx, me.id),
      commerce.grantedSince(ctx, me.id, Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    ]);
    return c.json({ characters: { used: slots.used, slots: slots.included + slots.extra.length }, stories: { used: quota.used, limit: quota.limit }, grantedPoints } satisfies MembershipUsage);
  })
  .get("/subscriptions", async (c) => c.json({ items: await commerce.subscriptionsOf(c.get("ctx"), viewerOf(c).id) }))
  .get("/payout-method", async (c) => c.json({ method: await commerce.payoutMethod(c.get("ctx"), viewerOf(c).id) }))
  // A stablecoin address; a changed one is usable after payout.address_change_hold_hours
  .put("/payout-method", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, SetPayoutMethod);
    const ctx = c.get("ctx");
    await creator.requireCanWithdraw(ctx, me.id);
    await limit(c, c.env.RL_WRITE);
    return c.json({ method: await commerce.setPayoutMethod(ctx, me.id, input) });
  })
  // ?account= one of the viewer's own Characters; default the viewer (whose list includes payouts from their Characters)
  .get("/payouts", async (c) => {
    const ctx = c.get("ctx");
    const me = viewerOf(c);
    const account = c.req.query("account");
    if (account) await commerce.requireWithdrawSource(ctx, me.id, account);
    const before = c.req.query("before") ?? null;
    const [items, earnings, networks, hold] = await Promise.all([
      commerce.payoutsOf(ctx, account ? { accountId: account } : { requestedBy: me.id }, before, limitOf(c)),
      commerce.earningsOf(ctx, account ?? me.id),
      commerce.payoutNetworks(ctx),
      commerce.holdFor(ctx, account ?? me.id),
    ]);
    return c.json({ items, earnings, networks: commerce.networkViews(networks), hold } satisfies PayoutList);
  })
  .get("/payouts/sources", async (c) => c.json({ items: (await commerce.payoutSources(c.get("ctx"), viewerOf(c).id)) satisfies PayoutSource[] }))
  .get("/payouts/quote", async (c) => c.json((await commerce.payoutQuote(c.get("ctx"), viewerOf(c).id, Math.max(0, Math.floor(Number(c.req.query("points")) || 0)))) satisfies PayoutQuote))
  .post("/payouts", async (c) => {
    const me = viewerOf(c);
    const { points, accountId } = await body(c, RequestPayout);
    const ctx = c.get("ctx");
    await creator.requireCanWithdraw(ctx, me.id);
    const id = await commerce.requestPayout(ctx, me.id, accountId ?? me.id, points, c.req.header("idempotency-key") ?? `${ctx.now}`);
    return c.json({ id }, 201);
  })
  .put("/message-pricing", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, v.object({ accountId: v.string(), startPrice: v.pipe(v.number(), v.integer(), v.minValue(0)), perMessage: v.pipe(v.number(), v.integer(), v.minValue(0)), exemptFollowed: v.boolean() }));
    const ctx = c.get("ctx");
    if (!(await accounts.canConfigure(ctx, me.id, input.accountId))) return c.json({ error: { code: "forbidden", message: "forbidden" } }, 403);
    if (input.startPrice > 0 || input.perMessage > 0) {
      if ((await ctx.config.get<{ paidMessages?: boolean }>("features", {})).paidMessages === false) throw new AppError("forbidden");
      const caps = await ctx.config.get<{ start: number; perMessage: number }>("chat.price_caps", { start: 5000, perMessage: 200 });
      if (input.startPrice > caps.start || input.perMessage > caps.perMessage) throw new AppError("price_out_of_range", undefined, { start: caps.start, perMessage: caps.perMessage });
      await creator.requireCreator(ctx, me.id);
    }
    await run(
      ctx.db.get("core"),
      `INSERT INTO message_pricing (account_id, start_price, per_message, exempt_followed, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET start_price = excluded.start_price, per_message = excluded.per_message, exempt_followed = excluded.exempt_followed, updated_at = excluded.updated_at`,
      input.accountId,
      input.startPrice,
      input.perMessage,
      input.exemptFollowed ? 1 : 0,
      ctx.now,
    );
    return c.body(null, 204);
  })
  .post("/uploads", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, v.object({ kind: v.picklist(["image", "video", "audio"]), contentType: v.string(), bytes: v.pipe(v.number(), v.integer(), v.minValue(1)) }));
    return c.json(await media.requestUpload(c.get("ctx"), me.id, input.kind, input.contentType, input.bytes));
  })
  .post("/uploads/complete", async (c) => {
    const me = viewerOf(c);
    const input = await body(
      c,
      v.object({
        key: v.string(),
        kind: v.picklist(["image", "video", "audio"]),
        target: v.optional(v.union([v.object({ type: v.picklist(["post", "story"]), id: v.string() }), v.object({ type: v.literal("chat") })])),
        // A Character's upload (its asset library), completed by someone who manages it
        as: v.optional(v.string()),
      }),
    );
    const ctx = c.get("ctx");
    const owner = input.as ?? me.id;
    if (owner !== me.id && !(await accounts.canManage(ctx, me.id, owner))) throw new AppError("forbidden");
    await media.complete(ctx, owner, input.key, input.kind, input.target ?? null);
    return c.body(null, 204);
  })
  // A chat or library video is sent once transcoded; the composer polls this.
  .get("/uploads/status", async (c) => {
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const owner = c.req.query("as") ?? me.id;
    if (owner !== me.id && !(await accounts.canManage(ctx, me.id, owner))) throw new AppError("forbidden");
    return c.json({ status: await media.uploadStatus(ctx, owner, c.req.query("key") ?? "") });
  })
  .get("/messaging-privacy", async (c) => {
    const me = viewerOf(c);
    const accountId = c.req.query("account") ?? me.id;
    if (accountId !== me.id && !(await accounts.canConfigure(c.get("ctx"), me.id, accountId))) throw new AppError("forbidden");
    return c.json(await chat.privacy(c.get("ctx"), accountId) satisfies MessagingPrivacy);
  })
  // Who can message me, online status and read receipts; the UserHub keeps a copy of the last two for presence and receipts.
  .put("/messaging-privacy", async (c) => {
    const me = viewerOf(c);
    const accountId = c.req.query("account") ?? me.id;
    const next = await chat.setPrivacy(c.get("ctx"), me.id, accountId, await body(c, MessagingPrivacyPatch));
    const hub = c.env.USER_HUB.getByName(accountId);
    await Promise.all([hub.setShowOnline(next.showOnline), hub.setReadReceipts(next.readReceipts)]);
    return c.json(next satisfies MessagingPrivacy);
  })
  .get("/characters", async (c) => c.json({ items: await characters.studio(c.get("ctx"), viewerOf(c).id) }))
  .get("/agency/members", async (c) => c.json({ items: await characters.members(c.get("ctx"), viewerOf(c).id) }))
  .post("/agency/members", async (c) => {
    const input = await body(c, InviteMember);
    await characters.invite(c.get("ctx"), viewerOf(c).id, input.username, input.role);
    return c.body(null, 204);
  })
  .delete("/agency/members/:memberId", async (c) => {
    await characters.removeMember(c.get("ctx"), viewerOf(c).id, c.req.param("memberId"));
    return c.body(null, 204);
  })
  .get("/agency/invites", async (c) => c.json({ items: await characters.invites(c.get("ctx"), viewerOf(c).id) }))
  .post("/agency/invites/:agencyId/accept", async (c) => {
    await characters.accept(c.get("ctx"), viewerOf(c).id, c.req.param("agencyId"));
    return c.body(null, 204);
  })
  .delete("/agency/invites/:agencyId", async (c) => {
    await characters.leave(c.get("ctx"), viewerOf(c).id, c.req.param("agencyId"));
    return c.body(null, 204);
  })
  .get("/export", async (c) => c.json({ current: await accounts.currentExport(c.get("ctx"), viewerOf(c).id) } satisfies { current: DataExportView | null }))
  .post("/export", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const { parts } = await body(c, DataExportRequest);
    return c.json(await accounts.requestExport(c.get("ctx"), me.id, parts), 202);
  })
  .delete("/export", async (c) => {
    await accounts.cancelExport(c.get("ctx"), viewerOf(c).id);
    return c.body(null, 204);
  })
  // Signed for the requesting account only; the web edge Worker checks the token and reads the private bucket.
  .get("/exports/:id/url", async (c) => {
    const id = c.req.param("id");
    if (!isExportId(id)) throw new AppError("not_found");
    if (exportExpired(id, Date.now())) throw new AppError("export_expired");
    const expiresAt = Math.floor(Date.now() / 1000) + EXPORT_URL_TTL_SEC;
    const me = viewerOf(c);
    const token = await signExport(c.env.PLAYBACK_SECRET, me.id, id, expiresAt);
    return c.json({ url: c.env.PUBLIC_ORIGIN + exportPath(me.id, id, token), expiresAt: expiresAt * 1000 } satisfies ExportDownloadView);
  })
  .get("/content-prefs", async (c) => c.json(await accounts.contentPrefs(c.get("ctx"), viewerOf(c).id)))
  .put("/content-prefs", async (c) => c.json(await accounts.updateContentPrefs(c.get("ctx"), viewerOf(c).id, await body(c, ContentPrefsPatch))))
  .get("/interests", async (c) => c.json({ tags: await accounts.interests(c.get("ctx"), viewerOf(c).id) }))
  .put("/interests", async (c) => {
    const { tags } = await body(c, SetInterests);
    return c.json({ tags: await accounts.setInterests(c.get("ctx"), viewerOf(c).id, tags) });
  })
  .get("/bookmarks", async (c) => c.json(await posts.bookmarks(c.get("ctx"), viewerOf(c).id, c.req.query("cursor"), limitOf(c))))
  .get("/identities", async (c) => c.json({ items: await auth.identities(c.get("ctx"), viewerOf(c).id) }))
  .post("/identities/google", async (c) => {
    const input = await body(c, LinkGoogle);
    if (!input.redirectUri.startsWith(c.env.PUBLIC_ORIGIN)) throw new AppError("bad_request");
    await auth.linkGoogle(c.get("ctx"), viewerOf(c).id, { code: input.code, redirectUri: input.redirectUri, clientId: c.env.GOOGLE_CLIENT_ID, clientSecret: c.env.GOOGLE_CLIENT_SECRET });
    return c.body(null, 204);
  })
  .delete("/identities/:provider{google|email}", async (c) => {
    await auth.unlinkIdentity(c.get("ctx"), viewerOf(c).id, c.req.param("provider") as "google" | "email");
    return c.body(null, 204);
  })
  // Starts the undo period; this device stays signed in (Settings offers the undo), other devices are signed out.
  // The deletion becomes final in the cron once the period is over (jobs scheduled.ts).
  .delete("/account", async (c) => {
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const at = await accounts.scheduleDeletion(ctx, me.id);
    const current = c.get("sessionId");
    if (current) {
      const revoked = await auth.revokeOtherSessions(ctx, me.id, current);
      const hub = c.env.USER_HUB.getByName(me.id);
      await Promise.all(revoked.map((sid) => hub.disconnectSession(sid)));
    }
    return c.json({ deleteAfter: new Date(at).toISOString() }, 202);
  })
  .post("/account/restore", async (c) => {
    if (!(await accounts.cancelDeletion(c.get("ctx"), viewerOf(c).id))) throw new AppError("not_found");
    return c.body(null, 204);
  });

/** What the provider's checkout page and invoices name a purchase, in the buyer's language */
function describeOrder(locale: string | undefined): commerce.Describe {
  const t = createT(resolveLocale(locale));
  return (o) =>
    o.kind === "points" ? t("checkout.points", { n: o.points })
      : o.kind === "character_slot" ? t("checkout.characterSlot")
      : t("checkout.plan", { tier: t(`membership.tier${o.tier}` as MessageKey), period: t(o.period === "month" ? "membership.monthly" : "membership.yearly") });
}
