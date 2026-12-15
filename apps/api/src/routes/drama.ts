import { UpsertSeries } from "@app/contracts";
import { AppError } from "@app/core";
import * as drama from "@app/domain/drama";
import * as recommend from "@app/domain/recommend";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { viewerOf } from "../lib/guards.ts";
import { body, limitOf } from "../lib/validate.ts";

export const dramaRoutes = router()
  .get("/shelf", async (c) => c.json(await drama.shelf(c.get("ctx"), c.req.query("cursor"), limitOf(c))))
  .get("/feed", async (c) => c.json(await recommend.dramaForYou(c.get("ctx"), c.req.query("cursor"), limitOf(c))))
  .get("/following", async (c) => c.json({ items: await drama.following(c.get("ctx"), viewerOf(c).id) }))
  .get("/series/:id", async (c) => {
    const s = await drama.series(c.get("ctx"), c.req.param("id"));
    if (!s) throw new AppError("not_found");
    return c.json(s);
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
  .put("/series/:id/follow", async (c) => {
    await drama.follow(c.get("ctx"), viewerOf(c).id, c.req.param("id"), true);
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
  });
