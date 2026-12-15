import { AiAvatarRequest, AiCopyRequest, AiImageRequest, AiLibraryQuery, AiLookRequest, AiVideoRequest, type AiImageInfo, type AiLookInfo } from "@app/contracts";
import { AppError } from "@app/core";
import * as commerce from "@app/domain/commerce";
import * as creation from "@app/domain/creation";
import { ModelError } from "@app/model";
import { requestModel } from "../adapters/model.ts";
import { router } from "../lib/app.ts";
import { limit, viewerOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

async function lookInfo(ctx: Parameters<typeof creation.lookPoints>[0], accountId: string): Promise<AiLookInfo> {
  const [pointsPerImage, b] = await Promise.all([creation.lookPoints(ctx), commerce.balance(ctx, accountId)]);
  return { pointsPerImage, balance: b.balance };
}

/**
 * AI creation tools (domain/creation): pictures and videos from a prompt, the AI library, look candidates for a
 * Character in the studio, copywriting help.
 */
export const aiRoutes = router()
  .get("/images/info", async (c) => {
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const [pointsPerImage, pointsPerVideo, b] = await Promise.all([creation.imagePoints(ctx), creation.videoPoints(ctx), commerce.balance(ctx, me.id)]);
    return c.json({ pointsPerImage, pointsPerVideo, balance: b.balance } satisfies AiImageInfo);
  })
  .post("/images", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, AiImageRequest);
    return c.json(await creation.startImages(c.get("ctx"), me.id, input), 202);
  })
  .post("/videos", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, AiVideoRequest);
    return c.json(await creation.startVideo(c.get("ctx"), me.id, input), 202);
  })
  // Generations of every kind are read and cancelled here.
  .get("/images/:id", async (c) => c.json(await creation.generation(c.get("ctx"), viewerOf(c).id, c.req.param("id"))))
  .post("/images/:id/cancel", async (c) => {
    await creation.cancel(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  })
  .get("/library", async (c) => {
    const f = query(c, AiLibraryQuery);
    return c.json(await creation.library(c.get("ctx"), viewerOf(c).id, f, c.req.query("cursor"), limitOf(c, 10, 20)));
  })
  .get("/sources", async (c) => c.json(await creation.sources(c.get("ctx"), viewerOf(c).id, c.req.query("cursor"), limitOf(c, 30, 60))))
  .get("/looks/:characterId/info", async (c) => c.json(await lookInfo(c.get("ctx"), viewerOf(c).id)))
  // The creation wizard's avatar, before the Character exists
  .get("/avatars/info", async (c) => c.json(await lookInfo(c.get("ctx"), viewerOf(c).id)))
  .post("/avatars", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, AiAvatarRequest);
    return c.json(await creation.startAvatar(c.get("ctx"), me.id, input), 202);
  })
  .get("/looks/:characterId", async (c) => c.json(await creation.looks(c.get("ctx"), viewerOf(c).id, c.req.param("characterId"), c.req.query("cursor"), limitOf(c, 5, 20))))
  .post("/looks/:characterId", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, AiLookRequest);
    return c.json(await creation.startLook(c.get("ctx"), me.id, c.req.param("characterId"), input), 202);
  })
  .post("/copy", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, AiCopyRequest);
    const ctx = c.get("ctx");
    const model = await requestModel(c.env, ctx.config, ctx, (p) => c.executionCtx.waitUntil(p));
    try {
      return c.json(await creation.copyAssist(ctx, model, me.id, input));
    } catch (e) {
      if (e instanceof ModelError) throw new AppError("ai_unavailable", e.message);
      throw e;
    }
  });
