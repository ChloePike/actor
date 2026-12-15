import { SERIES_STATS_PERIODS, EpisodeComment, EpisodeTip, RecordWatch, SeriesSettings, ShelfQuery, StudioEpisodeAction, UpsertSeries, type DramaShelfSections, type EpisodeCommentTarget, type EpisodeCommentView, type EpisodePlayback, type Page, type SeriesAnalytics, type SeriesDetail, type SeriesView, type StudioEpisodes, type StudioSeries, type StudioSeriesDetail } from "@app/contracts";
import { AppError } from "@app/core";
import * as drama from "@app/domain/drama";
import * as featured from "@app/domain/featured";
import * as moderation from "@app/domain/moderation";
import * as recommend from "@app/domain/recommend";
import { resolveLocale } from "@app/i18n";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { viewerOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

export const dramaRoutes = router()
  .get("/shelf", async (c) => {
    const q = query(c, ShelfQuery);
    return c.json((await drama.shelf(c.get("ctx"), q.cursor, limitOf(c), q.genre)) satisfies Page<SeriesView>);
  })
  // Weekly chart; series staff took off the drama chart are left out
  .get("/chart", async (c) => {
    const ctx = c.get("ctx");
    const [page, hidden] = await Promise.all([drama.weeklyChart(ctx, c.req.query("cursor"), limitOf(c)), featured.hiddenIds(ctx, "drama")]);
    return c.json({ ...page, items: page.items.filter((s) => !hidden.has(s.id)) } satisfies Page<SeriesView>);
  })
  // Theater rows above the full ranking; the featured row is the "drama" featured placement
  .get("/sections", async (c) => {
    const ctx = c.get("ctx");
    const ids = (await featured.liveIds(ctx, "drama")).map((i) => i.id);
    return c.json((await drama.sections(ctx, resolveLocale(c.req.query("locale")), ids)) satisfies DramaShelfSections);
  })
  .get("/feed", async (c) => c.json(await recommend.dramaForYou(c.get("ctx"), c.req.query("cursor"), limitOf(c))))
  // Series menu "don't recommend this series": it and ones like it drop out of the drama For you feed
  .post("/series/:id/not-interested", async (c) => {
    await recommend.notInterested(c.get("ctx"), viewerOf(c).id, c.req.param("id"), "series");
    return c.body(null, 204);
  })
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
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const r = v.safeParse(RecordWatch, await c.req.json().catch(() => ({})));
    await drama.watched(ctx, me.id, c.req.param("id"));
    if (r.success && r.output.episode) await drama.recordWatch(ctx, me.id, c.req.param("id"), r.output.episode);
    return c.body(null, 204);
  })
  .post("/episodes/:id/started", async (c) => {
    viewerOf(c);
    await drama.recordStart(c.get("ctx"), c.req.param("id"));
    return c.body(null, 204);
  })
  .get("/series/:id/analytics", async (c) => {
    const { period } = query(c, v.object({ period: v.optional(v.picklist(SERIES_STATS_PERIODS), "all") }));
    return c.json((await drama.analytics(c.get("ctx"), viewerOf(c).id, c.req.param("id"), period)) satisfies SeriesAnalytics);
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
  .get("/episodes/:id/playback", async (c) => c.json((await drama.playback(c.get("ctx"), c.req.param("id"))) satisfies EpisodePlayback))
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
