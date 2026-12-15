import { CreatePost, CreateStory, EditPost } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as commerce from "@app/domain/commerce";
import * as moderation from "@app/domain/moderation";
import * as posts from "@app/domain/posts";
import * as recommend from "@app/domain/recommend";
import * as stories from "@app/domain/stories";
import { many } from "@app/db";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { limit, viewerOf } from "../lib/guards.ts";
import { body, limitOf } from "../lib/validate.ts";

export const contentRoutes = router()
  .post("/posts", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CreatePost);
    const id = await posts.create(c.get("ctx"), me.id, {
      authorId: input.asAccountId ?? me.id,
      text: input.text,
      media: input.media,
      nsfw: input.nsfw,
      replyTo: input.replyTo,
      quoteOf: input.quoteOf,
      scheduledAt: input.scheduledAt ? Date.parse(input.scheduledAt) : undefined,
      draft: input.draft,
    });
    return c.json({ id }, 201);
  })
  .get("/posts/:id", async (c) => {
    const [p] = await posts.hydrate(c.get("ctx"), [c.req.param("id")], { direct: true });
    if (!p) throw new AppError("not_found");
    return c.json(p);
  })
  .patch("/posts/:id", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const { text } = await body(c, EditPost);
    await posts.edit(c.get("ctx"), me.id, c.req.param("id"), text);
    return c.body(null, 204);
  })
  .delete("/posts/:id", async (c) => {
    await posts.remove(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  })
  .get("/posts/:id/replies", async (c) => c.json(await posts.replies(c.get("ctx"), c.req.param("id"), c.req.query("cursor"), limitOf(c))))
  .put("/posts/:id/like", async (c) => {
    await posts.like(c.get("ctx"), viewerOf(c).id, c.req.param("id"), true);
    return c.body(null, 204);
  })
  .delete("/posts/:id/like", async (c) => {
    await posts.like(c.get("ctx"), viewerOf(c).id, c.req.param("id"), false);
    return c.body(null, 204);
  })
  .put("/posts/:id/bookmark", async (c) => {
    await posts.bookmark(c.get("ctx"), viewerOf(c).id, c.req.param("id"), true);
    return c.body(null, 204);
  })
  .delete("/posts/:id/bookmark", async (c) => {
    await posts.bookmark(c.get("ctx"), viewerOf(c).id, c.req.param("id"), false);
    return c.body(null, 204);
  })
  .post("/posts/:id/boost", async (c) => {
    const me = viewerOf(c);
    const { hours } = await body(c, v.object({ hours: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(168)) }));
    const ctx = c.get("ctx");
    const perHour = await ctx.config.get<number>("boost.points_per_hour", 20);
    const postId = c.req.param("id");
    const idem = c.req.header("idempotency-key") ?? `${postId}:${hours}:${ctx.now}`;
    await commerce.spend(ctx, me.id, perHour * hours, "boost", { type: "post", id: postId }, `boost:${me.id}:${idem}`);
    await posts.boost(ctx, me.id, postId, hours);
    return c.body(null, 204);
  })
  .post("/reports", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, v.object({ subject: v.picklist(["post", "account", "story", "episode", "message"]), id: v.string(), reason: v.pipe(v.string(), v.maxLength(500)) }));
    await moderation.report(c.get("ctx"), me.id, input.subject, input.id, input.reason);
    return c.body(null, 204);
  })
  // Home: "For you" is the viewer's ranked list cached in their UserHub (one DO call per page, D1 and Vectorize only on
  // a refill); "Following" is the UserHub timeline (one DO call) hydrated from replicas.
  .get("/feed/for-you", async (c) => c.json(await recommend.forYou(c.get("ctx"), c.req.query("cursor"), limitOf(c))))
  .get("/feed/following", async (c) => {
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const n = limitOf(c);
    const cur = decodeCursor(c.req.query("cursor"));
    const items = await c.env.USER_HUB.getByName(me.id).timeline(cur ? { createdAt: Number(cur[0]), postId: cur[1]! } : null, n + 1);
    const page = items.slice(0, n);
    const last = page[page.length - 1];
    return c.json({ items: await posts.hydrate(ctx, page.map((i) => i.postId)), next: items.length > n && last ? encodeCursor([last.createdAt, last.postId]) : null });
  })
  .get("/search/posts", async (c) => c.json({ items: await posts.search(c.get("ctx"), (c.req.query("q") ?? "").slice(0, 100), limitOf(c)) }))
  .post("/stories", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CreateStory);
    const id = await stories.create(c.get("ctx"), me.id, { authorId: input.asAccountId ?? me.id, media: input.media, nsfw: input.nsfw });
    return c.json({ id }, 201);
  })
  .get("/stories/rings", async (c) => {
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const followees = await many<{ followee_id: string }>(ctx.db.get("core"), "SELECT followee_id FROM follows WHERE follower_id = ? ORDER BY created_at DESC LIMIT 100", me.id);
    return c.json({ items: await stories.rings(ctx, [me.id, ...followees.map((f) => f.followee_id)]) });
  })
  .get("/stories/quota", async (c) => {
    const me = viewerOf(c);
    const as = c.req.query("as") ?? me.id;
    if (!(await accounts.canManage(c.get("ctx"), me.id, as))) throw new AppError("forbidden");
    return c.json(await stories.quota(c.get("ctx"), as));
  })
  .get("/stories/u/:username", async (c) => {
    viewerOf(c);
    return c.json(await stories.reel(c.get("ctx"), c.req.param("username")));
  })
  .get("/stories/:id/viewers", async (c) => c.json(await stories.viewers(c.get("ctx"), viewerOf(c).id, c.req.param("id"), c.req.query("cursor"), limitOf(c))))
  .put("/stories/:id/seen", async (c) => {
    await stories.markSeen(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  })
  .delete("/stories/:id", async (c) => {
    await stories.remove(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  });
