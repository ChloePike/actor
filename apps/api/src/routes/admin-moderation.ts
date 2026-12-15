import { ContentAction, ModeratedKind, PageQuery, ResolveReport } from "@app/contracts";
import { AppError } from "@app/core";
import * as moderation from "@app/domain/moderation";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { adminOf } from "../lib/guards.ts";
import { body, query } from "../lib/validate.ts";

export const adminModerationRoutes = router()
  .get("/reports", async (c) => {
    adminOf(c, "moderator");
    const { cursor, limit } = query(c, PageQuery);
    return c.json(await moderation.queue(c.get("ctx"), cursor, limit));
  })
  .get("/moderation/blocks", async (c) => {
    adminOf(c, "moderator");
    const { cursor, limit } = query(c, PageQuery);
    return c.json(await moderation.blocks(c.get("ctx"), cursor, limit));
  })
  .post("/reports/:id", async (c) => {
    const me = adminOf(c, "moderator");
    const { action } = await body(c, ResolveReport);
    const ctx = c.get("ctx");
    await moderation.resolve(ctx, c.req.param("id"), action);
    await audit(ctx.db.primary("core"), me.id, `report.${action}`, c.req.param("id"), null);
    return c.body(null, 204);
  })
  .post("/content/:kind/:id", async (c) => {
    const me = adminOf(c, "moderator");
    const kind = v.safeParse(ModeratedKind, c.req.param("kind"));
    if (!kind.success) throw new AppError("not_found");
    const { action } = await body(c, ContentAction);
    const ctx = c.get("ctx");
    await moderation.setRemoved(ctx, kind.output, c.req.param("id"), action === "remove");
    await audit(ctx.db.primary("core"), me.id, `${kind.output}.${action}`, c.req.param("id"), null);
    return c.body(null, 204);
  });
