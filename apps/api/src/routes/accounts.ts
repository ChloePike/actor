import { TimeZone, Username, type FollowState, type MeView, type ProfileView } from "@app/contracts";
import { AppError } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as graph from "@app/domain/graph";
import * as posts from "@app/domain/posts";
import * as stories from "@app/domain/stories";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { viewerOf } from "../lib/guards.ts";
import { body, limitOf } from "../lib/validate.ts";

const ProfilePatch = v.partial(
  v.object({
    displayName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50)),
    bio: v.pipe(v.string(), v.maxLength(300)),
    avatarKey: v.nullable(v.string()),
    bannerKey: v.nullable(v.string()),
    link: v.nullable(v.pipe(v.string(), v.url())),
    location: v.nullable(v.pipe(v.string(), v.maxLength(60))),
    isPrivate: v.boolean(),
    showNsfw: v.boolean(),
    locale: v.string(),
    timeZone: TimeZone,
    textFirst: v.boolean(),
  }),
);

async function resolve(ctx: Parameters<typeof accounts.byUsername>[0], username: string) {
  const a = await accounts.byUsername(ctx, username.toLowerCase());
  if (!a) throw new AppError("not_found");
  return a;
}

export const accountRoutes = router()
  .get("/me", async (c) => {
    const me = viewerOf(c);
    const a = await accounts.byId(c.get("ctx"), me.id);
    if (!a) throw new AppError("not_found");
    return c.json({ id: a.id, username: a.username, displayName: a.display_name, tier: a.tier, verified: a.verified, status: a.status, role: a.role, isPrivate: !!a.is_private, timeZone: a.time_zone, textFirst: !!a.text_first } satisfies MeView);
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
    const [summaries, rel, ring] = await Promise.all([accounts.summaries(ctx, [a.id]), graph.relationship(ctx, a.id), stories.ringOf(ctx, a)]);
    const summary = summaries.get(a.id);
    // An account that blocked the viewer looks like a missing one.
    if (!summary || rel.blockedBy) throw new AppError("not_found");
    // Each visit adds to the viewer's affinity with the account, so revisits count; sent after the response.
    const viewer = ctx.viewer;
    if (viewer && viewer.id !== a.id) c.executionCtx.waitUntil(ctx.jobs.dispatch({ type: "recommend.signal", accountId: viewer.id, signal: "visit", subject: "account", id: a.id }));
    return c.json({
      ...summary,
      bio: a.bio,
      banner: a.banner_key ? ctx.media.publicUrl(a.banner_key) : null,
      counts: { followers: a.followers, following: a.following, posts: a.posts },
      isPrivate: !!a.is_private,
      viewer: { following: rel.following, requested: rel.requested, isSelf: ctx.viewer?.id === a.id, manages: rel.manages, canView: rel.canView, blocking: rel.blocking, muting: rel.muting },
      createdAt: new Date(a.created_at).toISOString(),
      stories: ring,
    } satisfies ProfileView);
  })
  .get("/u/:username/posts", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    return c.json(await posts.byAuthor(ctx, a.id, c.req.query("cursor"), limitOf(c)));
  })
  .get("/u/:username/likes", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    return c.json(await posts.likedBy(ctx, a.id, c.req.query("cursor"), limitOf(c)));
  })
  .get("/u/:username/:dir{followers|following}", async (c) => {
    const ctx = c.get("ctx");
    const a = await resolve(ctx, c.req.param("username"));
    const page = await graph.list(ctx, a.id, c.req.param("dir") as "followers" | "following", c.req.query("cursor"), limitOf(c));
    const s = await accounts.summaries(ctx, page.items);
    return c.json({ items: page.items.map((id) => s.get(id)).filter(Boolean), next: page.next });
  })
  .put("/:id/follow", async (c) => {
    const state: FollowState = await graph.follow(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.json({ state });
  })
  .delete("/:id/follow", async (c) => {
    await graph.unfollow(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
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
