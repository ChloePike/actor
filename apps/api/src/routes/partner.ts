import { IngestEpisode } from "@app/contracts";
import { AppError } from "@app/core";
import * as drama from "@app/domain/drama";
import * as media from "@app/domain/media";
import * as oidc from "@app/domain/oidc";
import type { Context } from "hono";
import * as v from "valibot";
import { router, type AppEnv } from "../lib/app.ts";
import { body } from "../lib/validate.ts";
import { oidcKeys } from "./oidc.ts";

/** API for the external drama studio. Authenticated with OIDC access tokens issued by this platform. */
async function partner(c: Context<AppEnv>, scope: string) {
  const tok = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
  const claims = await oidc.verifyAccessToken(oidcKeys(c), tok);
  if (!claims || !claims.scopes.has(scope)) throw new AppError("unauthorized");
  await oidc.assertClientActive(c.get("ctx"), claims.clientId);
  return claims;
}

export const partnerRoutes = router()
  .post("/uploads", async (c) => {
    const p = await partner(c, "drama:write");
    const input = await body(c, v.object({ contentType: v.string(), bytes: v.pipe(v.number(), v.integer(), v.minValue(1)) }));
    return c.json(await media.requestEpisodeSourceUpload(c.get("ctx"), p.sub, input.contentType, input.bytes));
  })
  .post("/episodes", async (c) => {
    const p = await partner(c, "drama:write");
    const input = await body(c, IngestEpisode);
    const id = await drama.ingestEpisode(c.get("ctx"), p.clientId, p.sub, { ...input, publishAt: input.publishAt ? Date.parse(input.publishAt) : undefined });
    return c.json({ id, status: "processing" }, 202);
  })
  .get("/series/:id", async (c) => {
    const p = await partner(c, "drama:read");
    const s = await drama.series(c.get("ctx"), c.req.param("id"), { draftsFor: p.sub });
    if (!s) throw new AppError("not_found");
    return c.json(s);
  });
