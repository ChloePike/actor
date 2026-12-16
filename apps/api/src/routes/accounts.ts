import { ChangeUsername, ProfilePatch, Username, type AccountCard, type ActingInView, type FollowState, type MeView, type Page, type ProfileView, type ShortView } from "@app/contracts";
import { AppError } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as characters from "@app/domain/characters";
import * as commerce from "@app/domain/commerce";
import * as creator from "@app/domain/creator";
import * as drama from "@app/domain/drama";
import * as graph from "@app/domain/graph";
import * as links from "@app/domain/links";
import * as moderation from "@app/domain/moderation";
import * as posts from "@app/domain/posts";
import * as recommend from "@app/domain/recommend";
import * as stories from "@app/domain/stories";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { limit, viewerOf } from "../lib/guards.ts";
import { body, limitOf } from "../lib/validate.ts";

/** Names shown in "followed by x, y and N others you follow" */
const KNOWN_SAMPLE = 3;
const OWNED_CHARACTERS = 50;

async function resolve(ctx: Parameters<typeof accounts.byUsername>[0], username: string) {
  const a = await accounts.byUsername(ctx, username.toLowerCase());
  if (!a) throw new AppError("not_found");
  return a;
}

export const accountRoutes = router()
  .get("/me", async (c) => {
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const [a, minAge, days] = await Promise.all([accounts.byId(ctx, me.id), ctx.config.get<number>("age.min_nsfw", 18), accounts.usernameChangeDays(ctx)]);
    if (!a) throw new AppError("not_found");
    const changeAt = accounts.usernameChangeableAt(a.username_changed_at, days);
    return c.json({
      id: a.id,
      username: a.username,
      displayName: a.display_name,
      tier: a.tier,
      verified: a.verified,
      status: a.status,
      role: a.role,
      isPrivate: !!a.is_private,
      avatar: a.avatar_key ? ctx.media.publicUrl(a.avatar_key) : null,
      nsfwAllowed: accounts.nsfwAllowed(a.birthday, minAge, ctx.now),
      nsfwDisplay: accounts.nsfwDisplayOf(a.birthday, a.nsfw_display, minAge, ctx.now),
      nsfwAccount: !!a.nsfw_account,
      likesPrivate: !!a.likes_private,
      deleteAfter: a.status === "deleting" && a.delete_after ? new Date(a.delete_after).toISOString() : null,
      usernameChangeableAt: changeAt && changeAt > ctx.now ? new Date(changeAt).toISOString() : null,
      usernameChangeDays: days,
      birthday: a.birthday,
      timeZone: a.time_zone,
      textFirst: !!a.text_first,
      textFirstRate: a.text_first_rate,
    } satisfies MeView);
  })
  .put("/:id/username", async (c) => {
    const { username } = await body(c, ChangeUsername);
    await accounts.changeUsername(c.get("ctx"), viewerOf(c).id, c.req.param("id"), username);
    return c.body(null, 204);
  })
  .patch("/:id/profile", async (c) => {
    const me = viewerOf(c);
    await accounts.updateProfile(c.get("ctx"), me.id, c.req.param("id"), await body(c, ProfilePatch));
    return c.body(null, 204);
  })
  .get("/check-username/:username", async (c) => {
    const r = v.safeParse(Username, c.req.param("username"));
    if (!r.success) return c.json({ available: false, reason: "invalid" });
    return c.json({ available: await accounts.usernameAvailable(c.get("ctx"), r.output) });
  })
  .get("/u/:username", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    const viewerId = ctx.viewer?.id ?? null;
    const [summaries, rel, ring, card, tippable, known, subscribed] = await Promise.all([
      accounts.summaries(ctx, [a.id]),
      graph.relationship(ctx, a.id),
      stories.ringOf(ctx, a),
      a.kind === "character" ? characters.card(ctx, a.id) : Promise.resolve(null),
      creator.approvedAmong(ctx, [a.id]),
      viewerId && viewerId !== a.id ? graph.knownFollowers(ctx, viewerId, a.id, KNOWN_SAMPLE) : Promise.resolve(null),
      viewerId && viewerId !== a.id ? graph.subscribed(ctx, viewerId, a.id) : Promise.resolve(false),
    ]);
    const summary = summaries.get(a.id);
    // An account that blocked the viewer looks like a missing one.
    if (!summary || rel.blockedBy) throw new AppError("not_found");
    const [pinned, knownNames] = await Promise.all([
      a.pinned_post_id && rel.canView ? posts.hydrate(ctx, [a.pinned_post_id], { direct: true }) : Promise.resolve([]),
      known?.ids.length ? accounts.summaries(ctx, known.ids) : Promise.resolve(new Map()),
    ]);
    // Each visit adds to the viewer's affinity with the account, so revisits count; sent after the response.
    const viewer = ctx.viewer;
    if (viewer && viewer.id !== a.id) c.executionCtx.waitUntil(ctx.jobs.dispatch({ type: "recommend.signal", accountId: viewer.id, signal: "visit", subject: "account", id: a.id }));
    const linksOf = await links.lookup(ctx, [{ text: a.bio, by: a.id }, { text: a.link_url ?? "", by: a.id }]);
    return c.json({
      ...summary,
      ...links.withLinks({ ...linksOf(a.bio), ...linksOf(a.link_url ?? "") }),
      bio: a.bio,
      banner: a.banner_key ? ctx.media.publicUrl(a.banner_key) : null,
      link: a.link_url,
      location: a.location,
      counts: { followers: a.followers, following: a.following, posts: a.posts },
      isPrivate: !!a.is_private,
      nsfw: !!a.nsfw_account,
      likesPrivate: !!a.likes_private,
      pinned: pinned[0] ?? null,
      character: card,
      tippable: tippable.has(a.id),
      knownFollowers: known ? { sample: known.ids.flatMap((id) => knownNames.get(id) ?? []), total: known.total } : null,
      viewer: { following: rel.following, followsYou: rel.followsYou, requested: rel.requested, isSelf: ctx.viewer?.id === a.id, manages: rel.manages, canView: rel.canView, blocking: rel.blocking, muting: rel.muting, subscribed },
      createdAt: new Date(a.created_at).toISOString(),
      stories: ring,
    } satisfies ProfileView);
  })
  .get("/u/:username/posts", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    return c.json(await posts.byAuthor(ctx, a.id, c.req.query("cursor"), limitOf(c)));
  })
  .get("/u/:username/shorts", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    return c.json((await posts.shortViews(ctx, await posts.shortsByAuthor(ctx, a.id, c.req.query("cursor"), limitOf(c)))) satisfies Page<ShortView>);
  })
  .get("/u/:username/likes", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    return c.json(await posts.likedBy(ctx, a.id, c.req.query("cursor"), limitOf(c)));
  })
  .get("/u/:username/series", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    return c.json(await drama.byAccount(ctx, a.id, c.req.query("cursor"), limitOf(c)));
  })
  .get("/u/:username/acting", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    return c.json((a.kind === "character" ? await drama.actingIn(ctx, a.id, limitOf(c, 10, 20)) : { items: [], total: 0 }) satisfies ActingInView);
  })
  .get("/u/:username/characters", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    return c.json({ items: a.kind === "human" ? await accounts.ownedCharacters(ctx, a.id, OWNED_CHARACTERS) : [] } satisfies { items: AccountCard[] });
  })
  // Character profiles' "similar Characters" rail
  .get("/u/:username/similar", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    return c.json({ items: a.kind === "character" ? await accounts.similarCharacters(ctx, a.id, limitOf(c, 3, 10)) : [] } satisfies { items: AccountCard[] });
  })
  // Tip the account itself (profile "Tip"); the recipient must be in the creator program.
  .post("/:id/tips", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, v.object({ points: v.pipe(v.number(), v.integer(), v.minValue(1)), note: v.optional(v.pipe(v.string(), v.maxLength(140))) }));
    const ctx = c.get("ctx");
    const to = c.req.param("id");
    await graph.assertCanView(ctx, to);
    await creator.requireCreator(ctx, to);
    const id = await commerce.tip(ctx, me.id, to, input.points, null, input.note ?? null, c.req.header("idempotency-key") ?? `${me.id}:${ctx.now}`);
    return c.json({ id }, 201);
  })
  .get("/u/:username/:dir{followers|following|mutual|known}", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    const q = c.req.query("q")?.trim().slice(0, 50) || undefined;
    const page = await graph.list(ctx, a.id, c.req.param("dir") as graph.FollowDir, c.req.query("cursor"), limitOf(c), q);
    return c.json({ items: await accounts.cards(ctx, page.items), next: page.next } satisfies Page<AccountCard>);
  })
  .put("/:id/follow", async (c) => {
    await moderation.checkRate(c.get("ctx"), viewerOf(c).id, "follow");
    const state: FollowState = await graph.follow(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.json({ state });
  })
  .delete("/:id/follow", async (c) => {
    await graph.unfollow(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  })
  // Profile bell: a notification for each new post of the account
  .put("/:id/subscribe", async (c) => {
    await graph.subscribe(c.get("ctx"), viewerOf(c).id, c.req.param("id"), true);
    return c.body(null, 204);
  })
  .delete("/:id/subscribe", async (c) => {
    await graph.subscribe(c.get("ctx"), viewerOf(c).id, c.req.param("id"), false);
    return c.body(null, 204);
  })
  // "Stop recommending this account" (profile menu): the account leaves the viewer's For you feeds.
  .post("/:id/not-interested", async (c) => {
    await recommend.stopRecommending(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  })
  .get("/:id/follow-requests", async (c) => c.json(await graph.followRequests(c.get("ctx"), viewerOf(c).id, c.req.param("id"), c.req.query("cursor"), limitOf(c))))
  .post("/:id/follow-requests/:requester/:answer{approve|decline}", async (c) => {
    await graph.answerFollowRequest(c.get("ctx"), viewerOf(c).id, c.req.param("id"), c.req.param("requester"), c.req.param("answer") === "approve");
    return c.body(null, 204);
  })
  .put("/:id/:kind{block|mute}", async (c) => {
    await graph.block(c.get("ctx"), viewerOf(c).id, c.req.param("id"), c.req.param("kind") as "block" | "mute");
    return c.body(null, 204);
  })
  .delete("/:id/:kind{block|mute}", async (c) => {
    await graph.unblock(c.get("ctx"), viewerOf(c).id, c.req.param("id"), c.req.param("kind") as "block" | "mute");
    return c.body(null, 204);
  });
