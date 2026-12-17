import { CreateHighlight, type CreatedPost, CreatePost, CreateShort, ShortsQuery, type ShortView, CreateReport, CreateSound, SoundListQuery, type Page, type SoundView, CreateStory, EditPost, parseMessageReportId, PlaceSearch, PollVote, PostTip, PostViews, type PlaceView, ReorderHighlights, SetPostVisibility, StoryAnswer, StoryReaction, StoryReply, StoryTip, UpdateDraft, UpdateHighlight } from "@app/contracts";
import { ErrorCode } from "@app/contracts/realtime";
import { AppError, decodeCursor, encodeCursor, photonGeocoder } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as commerce from "@app/domain/commerce";
import * as geo from "@app/domain/geo";
import * as moderation from "@app/domain/moderation";
import * as posts from "@app/domain/posts";
import * as publiccache from "@app/domain/publiccache";
import * as recommend from "@app/domain/recommend";
import * as stories from "@app/domain/stories";
import { many } from "@app/db";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { openDm, sendRefused } from "../lib/dm.ts";
import { limit, viewerOf, wantsPending } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

const DraftsQuery = v.object({ tab: v.optional(v.picklist(["drafts", "scheduled"]), "drafts"), cursor: v.optional(v.string()) });

export const contentRoutes = router()
  .post("/posts", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CreatePost);
    await moderation.checkRate(c.get("ctx"), me.id, input.replyTo ? "reply" : "post");
    const created = await posts.publishAsync(c.get("ctx"), me.id, {
      authorId: input.asAccountId ?? me.id,
      text: input.text,
      media: input.media,
      nsfw: input.nsfw,
      replyTo: input.replyTo,
      quoteOf: input.quoteOf,
      visibility: input.visibility,
      replyPolicy: input.replyPolicy,
      sound: input.sound,
      location: input.location,
      place: input.place,
      scheduledAt: input.scheduledAt ? Date.parse(input.scheduledAt) : undefined,
      draft: input.draft,
    });
    return c.json(created satisfies CreatedPost, 201);
  })
  // Place suggestions for the composer's location; an empty list while geo.provider is off
  .get("/places", async (c) => {
    const me = viewerOf(c);
    const { q } = query(c, PlaceSearch);
    const lang = c.req.header("accept-language")?.split(/[,;]/)[0]?.trim() || "en";
    return c.json({ items: await geo.search(c.get("ctx"), me.id, q, lang, () => photonGeocoder()) } satisfies { items: PlaceView[] });
  })
  // The viewer's own drafts and scheduled posts; Characters' queues are under /characters/queue.
  .get("/drafts", async (c) => {
    const me = viewerOf(c);
    const q = query(c, DraftsQuery);
    return c.json(await posts.queue(c.get("ctx"), [me.id], q.tab, q.cursor, limitOf(c)));
  })
  .get("/drafts/:id", async (c) => c.json(await posts.draft(c.get("ctx"), viewerOf(c).id, c.req.param("id"))))
  .patch("/drafts/:id", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, UpdateDraft);
    await posts.updateQueued(c.get("ctx"), me.id, c.req.param("id"), {
      text: input.text,
      nsfw: input.nsfw,
      media: input.media,
      visibility: input.visibility,
      replyPolicy: input.replyPolicy,
      sound: input.sound,
      location: input.location,
      place: input.place,
      publishAt: input.scheduledAt === undefined ? undefined : input.scheduledAt === null ? null : Date.parse(input.scheduledAt),
    });
    return c.body(null, 204);
  })
  // Published now, or scheduled when the draft has a future publish time
  .post("/drafts/:id/publish", async (c) => c.json({ status: await posts.release(c.get("ctx"), viewerOf(c).id, c.req.param("id"), false) }))
  .get("/posts/:id", async (c) => {
    const ctx = c.get("ctx");
    try {
      return c.json(await posts.withParents(ctx, await publiccache.postPage(ctx, c.req.param("id"))));
    } catch (e) {
      // Just published through the queue: the author's hub has it before D1 does
      const pending = e instanceof AppError && e.code === "not_found" && wantsPending(c) ? await posts.pendingDetail(ctx, c.req.param("id")) : null;
      if (!pending) throw e;
      return c.json(await posts.withParents(ctx, pending));
    }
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
  // Batches of posts seen on screen (heat pool views, post view counts); queued, no D1 write here
  .post("/posts/views", async (c) => {
    const me = viewerOf(c);
    const { ids } = await body(c, PostViews);
    await posts.queueViews(c.get("ctx"), me.id, ids);
    return c.body(null, 204);
  })
  .get("/posts/:id/replies", async (c) => {
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const page = await posts.replies(ctx, id, c.req.query("cursor"), limitOf(c), { thread: c.req.query("thread") === "1" }).catch(async (e: unknown) => {
      // The viewer's own post the queue has not written yet has no replies
      if (e instanceof AppError && e.code === "not_found" && wantsPending(c) && (await posts.pendingDetail(ctx, id))) return { items: [], next: null };
      throw e;
    });
    return c.json(wantsPending(c) ? await posts.mergePending(ctx, page, c.req.query("cursor"), (e) => e.replyTo === c.req.param("id")) : page);
  })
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
  .put("/posts/:id/pin", async (c) => {
    await posts.pin(c.get("ctx"), viewerOf(c).id, c.req.param("id"), true);
    return c.body(null, 204);
  })
  .delete("/posts/:id/pin", async (c) => {
    await posts.pin(c.get("ctx"), viewerOf(c).id, c.req.param("id"), false);
    return c.body(null, 204);
  })
  .put("/posts/:id/repost", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    await posts.repost(c.get("ctx"), me.id, c.req.param("id"), true);
    return c.body(null, 204);
  })
  .delete("/posts/:id/repost", async (c) => {
    await posts.repost(c.get("ctx"), viewerOf(c).id, c.req.param("id"), false);
    return c.body(null, 204);
  })
  .put("/posts/:id/visibility", async (c) => {
    const { visibility } = await body(c, SetPostVisibility);
    await posts.setVisibility(c.get("ctx"), viewerOf(c).id, c.req.param("id"), visibility);
    return c.body(null, 204);
  })
  .post("/posts/:id/tip", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, PostTip);
    const ctx = c.get("ctx");
    const id = await posts.tip(ctx, me.id, c.req.param("id"), input.points, input.note ?? null, `post-tip:${me.id}:${c.req.header("idempotency-key") ?? ctx.now}`);
    return c.json({ id }, 201);
  })
  // "Not interested" (post menu): the post and ones like it drop out of the viewer's For you feed.
  .post("/posts/:id/not-interested", async (c) => {
    await recommend.notInterested(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  })
  .post("/reports", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CreateReport);
    if (input.subject === "message" && !parseMessageReportId(input.id)) throw new AppError("bad_request");
    if (input.subject === "group" && !input.id.startsWith("grp-")) throw new AppError("bad_request");
    await moderation.report(c.get("ctx"), me.id, input.subject, input.id, input.reason);
    return c.body(null, 204);
  })
  // Home: "For you" is the viewer's ranked list cached in their UserHub (one DO call per page, D1 and Vectorize only on
  // a refill); "Following" is the UserHub timeline (one DO call) plus fan-in of large accounts, hydrated from replicas.
  .get("/feed/for-you", async (c) => {
    const ctx = c.get("ctx");
    return c.json(ctx.viewer ? await recommend.forYou(ctx, c.req.query("cursor"), limitOf(c)) : await publiccache.explorePosts(ctx, c.req.query("cursor"), limitOf(c)));
  })
  .get("/feed/following", async (c) => {
    const me = viewerOf(c);
    const hub = c.env.USER_HUB.getByName(me.id);
    // The timeline holds IDs only; posts that are gone or now hidden (block, mute) are topped up by collect().
    const page = await posts.following(c.get("ctx"), me.id, (before, n) => hub.timeline(before, n), c.req.query("cursor"), limitOf(c));
    return c.json(wantsPending(c) ? await posts.mergePending(c.get("ctx"), page, c.req.query("cursor"), (e) => !e.replyTo) : page);
  })
  // Shorts: vertical videos (posts with short = 1); likes, replies, tips and reports use the post routes.
  .post("/shorts", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CreateShort);
    await moderation.checkRate(c.get("ctx"), me.id, "post");
    const { asAccountId, scheduledAt, ...rest } = input;
    const id = await posts.createShort(c.get("ctx"), me.id, { ...rest, authorId: asAccountId ?? me.id, scheduledAt: scheduledAt ? Date.parse(scheduledAt) : undefined });
    return c.json({ id }, 201);
  })
  .get("/shorts", async (c) => {
    const { feed, cursor } = query(c, ShortsQuery);
    const ctx = c.get("ctx");
    const page = feed === "following" ? await posts.shortsFollowing(ctx, viewerOf(c).id, cursor, limitOf(c, 6, 20)) : await recommend.shortsForYou(ctx, cursor, limitOf(c, 6, 20));
    return c.json((await posts.shortViews(ctx, page)) satisfies Page<ShortView>);
  })
  .get("/search/posts", async (c) => c.json({ items: await posts.search(c.get("ctx"), (c.req.query("q") ?? "").slice(0, 100), limitOf(c)) }))
  .post("/stories", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CreateStory);
    const id = await stories.create(c.get("ctx"), me.id, { authorId: input.asAccountId ?? me.id, media: input.media, library: input.library, post: input.post, overlays: input.overlays, nsfw: input.nsfw, sound: input.sound });
    return c.json({ id }, 201);
  })
  .post("/sounds", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CreateSound);
    const id = await stories.createSound(c.get("ctx"), me.id, { authorId: input.asAccountId ?? me.id, key: input.key, title: input.title, durationMs: input.durationMs });
    return c.json({ id }, 201);
  })
  .get("/sounds", async (c) => {
    const me = viewerOf(c);
    const { cursor, ...input } = query(c, SoundListQuery);
    return c.json((await stories.soundList(c.get("ctx"), me.id, input, cursor, limitOf(c, 20, 50))) satisfies Page<SoundView>);
  })
  .get("/sounds/:id", async (c) => {
    viewerOf(c);
    return c.json(await stories.sound(c.get("ctx"), c.req.param("id")));
  })
  .get("/sounds/:id/stories", async (c) => {
    viewerOf(c);
    return c.json(await stories.soundStories(c.get("ctx"), c.req.param("id"), c.req.query("cursor"), limitOf(c, 30, 60)));
  })
  .get("/stories/library", async (c) => c.json(await stories.library(c.get("ctx"), viewerOf(c).id, c.req.query("cursor"), limitOf(c, 30, 60))))
  .get("/stories/highlights/u/:username", async (c) => c.json({ items: await stories.highlights(c.get("ctx"), c.req.param("username")) }))
  .get("/stories/highlights/:id", async (c) => {
    viewerOf(c);
    return c.json(await stories.highlightReel(c.get("ctx"), c.req.param("id")));
  })
  .post("/stories/highlights", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CreateHighlight);
    const id = await stories.createHighlight(c.get("ctx"), me.id, { authorId: input.asAccountId ?? me.id, title: input.title, storyIds: input.storyIds, coverStoryId: input.coverStoryId });
    return c.json({ id }, 201);
  })
  .put("/stories/highlights/order", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, ReorderHighlights);
    await stories.reorderHighlights(c.get("ctx"), me.id, input.asAccountId ?? me.id, input.ids);
    return c.body(null, 204);
  })
  .patch("/stories/highlights/:id", async (c) => {
    const input = await body(c, UpdateHighlight);
    await stories.updateHighlight(c.get("ctx"), viewerOf(c).id, c.req.param("id"), input);
    return c.body(null, 204);
  })
  .delete("/stories/highlights/:id", async (c) => {
    await stories.deleteHighlight(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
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
  .put("/stories/:id/like", async (c) => {
    await stories.like(c.get("ctx"), viewerOf(c).id, c.req.param("id"), true);
    return c.body(null, 204);
  })
  .delete("/stories/:id/like", async (c) => {
    await stories.like(c.get("ctx"), viewerOf(c).id, c.req.param("id"), false);
    return c.body(null, 204);
  })
  .post("/stories/:id/vote", async (c) => {
    const { option } = await body(c, PollVote);
    return c.json(await stories.vote(c.get("ctx"), viewerOf(c).id, c.req.param("id"), option));
  })
  .post("/stories/:id/answer", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const { text } = await body(c, StoryAnswer);
    await stories.answer(c.get("ctx"), me.id, c.req.param("id"), text);
    return c.body(null, 204);
  })
  .get("/stories/:id/answers", async (c) => c.json(await stories.answers(c.get("ctx"), viewerOf(c).id, c.req.param("id"), c.req.query("cursor"), limitOf(c))))
  .put("/stories/:id/reaction", async (c) => {
    const { emoji } = await body(c, StoryReaction);
    await stories.react(c.get("ctx"), viewerOf(c).id, c.req.param("id"), emoji);
    return c.body(null, 204);
  })
  .post("/stories/:id/tip", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, StoryTip);
    const ctx = c.get("ctx");
    const id = await stories.tip(ctx, me.id, c.req.param("id"), input.points, input.note ?? null, `story-tip:${me.id}:${c.req.header("idempotency-key") ?? ctx.now}`);
    return c.json({ id }, 201);
  })
  /** A reply is a DM to the author quoting the Story; paid-message pricing and the Character chat cap apply as in chat. */
  .post("/stories/:id/reply", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, StoryReply);
    const ctx = c.get("ctx");
    const storyId = c.req.param("id");
    const target = await stories.replyTarget(ctx, me.id, storyId);
    const conversationId = await openDm(c, me.id, target.authorId);
    const r = await c.env.CONVERSATION.getByName(conversationId).send(me.id, {
      clientId: input.clientId,
      text: input.text,
      media: [],
      maxPricePoints: input.maxPricePoints,
      replyToId: "",
      story: { storyId, authorId: target.authorId, previewUrl: target.preview, nsfw: target.nsfw },
    });
    if ("error" in r) throw sendRefused(r);
    await stories.markReplied(ctx, me.id, storyId);
    return c.json({ conversationId, messageId: r.messageId }, 201);
  })
  .delete("/stories/:id", async (c) => {
    await stories.remove(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  });
