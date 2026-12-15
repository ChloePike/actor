import { EpisodeComment, EpisodeTip, SeriesSettings, StudioEpisodeAction, UpsertSeries, type EpisodeCommentTarget, type EpisodeCommentView, type Page, type SeriesDetail, type StudioEpisodes, type StudioSeries, type StudioSeriesDetail } from "@app/contracts";
import { AppError } from "@app/core";
import * as drama from "@app/domain/drama";
import * as moderation from "@app/domain/moderation";
import * as recommend from "@app/domain/recommend";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { viewerOf } from "../lib/guards.ts";
import { body, limitOf } from "../lib/validate.ts";

export const dramaRoutes = router()
  .get("/shelf", async (c) => c.json(await drama.shelf(c.get("ctx"), c.req.query("cursor"), limitOf(c))))
  .get("/feed", async (c) => c.json(await recommend.dramaForYou(c.get("ctx"), c.req.query("cursor"), limitOf(c))))
  .get("/following", async (c) => c.json({ items: await drama.following(c.get("ctx"), viewerOf(c).id) }))
  .get("/mine", async (c) => c.json((await drama.mine(c.get("ctx"), viewerOf(c).id, c.req.query("cursor"), limitOf(c))) satisfies Page<StudioSeries>))
  .get("/studio/series/:id", async (c) => c.json((await drama.studioSeries(c.get("ctx"), viewerOf(c).id, c.req.param("id"))) satisfies StudioSeriesDetail))
  .get("/studio/series/:id/episodes", async (c) => c.json((await drama.studioEpisodes(c.get("ctx"), viewerOf(c).id, c.req.param("id"))) satisfies StudioEpisodes))
  .post("/studio/episodes/:id", async (c) => {
    const input = await body(c, StudioEpisodeAction);
    await drama.episodeAction(c.get("ctx"), viewerOf(c).id, c.req.param("id"), input);
    return c.body(null, 204);
  })
  .get("/series/:id", async (c) => {
    const s = await drama.series(c.get("ctx"), c.req.param("id"));
    if (!s) throw new AppError("not_found");
    return c.json(s satisfies SeriesDetail);
  })
  .post("/series", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, UpsertSeries);
    return c.json({ id: await drama.upsertSeries(c.get("ctx"), me.id, input) }, 201);
  })
  .put("/series/:id", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, UpsertSeries);
    return c.json({ id: await drama.upsertSeries(c.get("ctx"), me.id, { ...input, id: c.req.param("id") }) });
  })
  .patch("/series/:id/settings", async (c) => {
    const input = await body(c, SeriesSettings);
    await drama.updateSettings(c.get("ctx"), viewerOf(c).id, c.req.param("id"), input);
    return c.body(null, 204);
  })
  .put("/series/:id/follow", async (c) => {
    await drama.follow(c.get("ctx"), viewerOf(c).id, c.req.param("id"), true);
    return c.body(null, 204);
  })
  .delete("/series/:id", async (c) => {
    await drama.takeDown(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  })
  .delete("/series/:id/follow", async (c) => {
    await drama.follow(c.get("ctx"), viewerOf(c).id, c.req.param("id"), false);
    return c.body(null, 204);
  })
  // The player reports an episode played to the end; it feeds the viewer's recommendations.
  .post("/series/:id/watched", async (c) => {
    await drama.watched(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  })
  .post("/series/:id/unlock", async (c) => {
    const { episode } = await body(c, v.object({ episode: v.pipe(v.number(), v.integer(), v.minValue(0)) }));
    await drama.unlock(c.get("ctx"), viewerOf(c).id, c.req.param("id"), episode);
    return c.body(null, 204);
  })
  .put("/episodes/:id/like", async (c) => {
    await drama.like(c.get("ctx"), viewerOf(c).id, c.req.param("id"), true);
    return c.body(null, 204);
  })
  .delete("/episodes/:id/like", async (c) => {
    await drama.like(c.get("ctx"), viewerOf(c).id, c.req.param("id"), false);
    return c.body(null, 204);
  })
  .get("/episodes/:id/comments", async (c) => c.json((await drama.comments(c.get("ctx"), c.req.param("id"), c.req.query("cursor"), limitOf(c))) satisfies Page<EpisodeCommentView>))
  .post("/episodes/:id/comments", async (c) => {
    const { text } = await body(c, EpisodeComment);
    await moderation.checkRate(c.get("ctx"), viewerOf(c).id, "comment");
    return c.json((await drama.comment(c.get("ctx"), viewerOf(c).id, c.req.param("id"), text)) satisfies EpisodeCommentView, 201);
  })
  .delete("/comments/:id", async (c) => {
    await drama.deleteComment(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  })
  .put("/comments/:id/like", async (c) => {
    await drama.likeComment(c.get("ctx"), viewerOf(c).id, c.req.param("id"), true);
    return c.body(null, 204);
  })
  .delete("/comments/:id/like", async (c) => {
    await drama.likeComment(c.get("ctx"), viewerOf(c).id, c.req.param("id"), false);
    return c.body(null, 204);
  })
  .get("/comments/:id/target", async (c) => c.json((await drama.commentTarget(c.get("ctx"), c.req.param("id"))) satisfies EpisodeCommentTarget))
  .post("/episodes/:id/tip", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, EpisodeTip);
    const ctx = c.get("ctx");
    const id = await drama.tip(ctx, me.id, c.req.param("id"), input.points, input.note ?? null, c.req.header("idempotency-key") ?? `${me.id}:${ctx.now}`);
    return c.json({ id }, 201);
  });
