import { ContentAction, OfficialSoundEdit, OfficialSoundInput, OfficialSoundUpload, type OfficialSoundView, type Page } from "@app/contracts";
import { AppError } from "@app/core";
import * as media from "@app/domain/media";
import * as moderation from "@app/domain/moderation";
import * as stories from "@app/domain/stories";
import { router } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { staffOf } from "../lib/guards.ts";
import { body, limitOf } from "../lib/validate.ts";

/** Official sounds (console Content, Sounds): staff upload audio, and an optional cover, straight to storage first */
export const adminSoundRoutes = router()
  .get("/sounds", async (c) => {
    staffOf(c);
    return c.json((await stories.officialSounds(c.get("ctx"), c.req.query("cursor"), limitOf(c, 30, 60))) satisfies Page<OfficialSoundView>);
  })
  .post("/sounds/uploads", async (c) => {
    const me = staffOf(c);
    const input = await body(c, OfficialSoundUpload);
    return c.json(await media.requestUpload(c.get("ctx"), me.id, input.kind, input.contentType, input.bytes));
  })
  .post("/sounds", async (c) => {
    const me = staffOf(c);
    const input = await body(c, OfficialSoundInput);
    const ctx = c.get("ctx");
    const id = await stories.createOfficialSound(ctx, me.id, input);
    await audit(ctx.db.primary("core"), me.id, "sound.official_create", id, { title: input.title, artist: input.artist });
    return c.json({ id }, 201);
  })
  .put("/sounds/:id", async (c) => {
    const me = staffOf(c);
    const input = await body(c, OfficialSoundEdit);
    const ctx = c.get("ctx");
    await stories.editOfficialSound(ctx, me.id, c.req.param("id"), input);
    await audit(ctx.db.primary("core"), me.id, "sound.official_edit", c.req.param("id"), { title: input.title, artist: input.artist });
    return c.body(null, 204);
  })
  // Takedown and restore of an official sound; users' sounds go through moderation (POST /content/sound/:id)
  .post("/sounds/:id", async (c) => {
    const me = staffOf(c);
    const { action } = await body(c, ContentAction);
    const removed = action === "remove";
    const ctx = c.get("ctx");
    if (!(await stories.isOfficialSound(ctx, c.req.param("id")))) throw new AppError("not_found");
    await moderation.setRemoved(ctx, "sound", c.req.param("id"), removed);
    await audit(ctx.db.primary("core"), me.id, removed ? "sound.official_remove" : "sound.official_restore", c.req.param("id"), null);
    return c.body(null, 204);
  });
