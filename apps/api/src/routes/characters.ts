import { Username } from "@app/contracts";
import { AppError, newId } from "@app/core";
import type { TierEntitlements } from "@app/domain/config";
import { batch, one, run, stmt } from "@app/db";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { viewerOf } from "../lib/guards.ts";
import { body } from "../lib/validate.ts";

const CreateCharacter = v.object({
  username: Username,
  displayName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50)),
  bio: v.optional(v.pipe(v.string(), v.maxLength(300)), ""),
  persona: v.pipe(v.string(), v.minLength(1), v.maxLength(8000)),
  greeting: v.optional(v.pipe(v.string(), v.maxLength(1000)), ""),
  avatarKey: v.optional(v.string()),
  nsfw: v.optional(v.boolean(), false),
  publishMode: v.optional(v.picklist(["self", "agency"]), "self"),
});

const UpdateCharacter = v.partial(
  v.object({
    persona: v.pipe(v.string(), v.minLength(1), v.maxLength(8000)),
    greeting: v.pipe(v.string(), v.maxLength(1000)),
    proactive: v.boolean(),
    autopost: v.record(v.string(), v.unknown()),
    nsfw: v.boolean(),
    publishMode: v.picklist(["self", "agency"]),
  }),
);

export const characterRoutes = router()
  .post("/", async (c) => {
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const input = await body(c, CreateCharacter);
    const core = ctx.db.get("core");
    const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
    const owned = await one<{ n: number }>(core, "SELECT COUNT(*) AS n FROM accounts WHERE owner_id = ? AND kind = 'character' AND status <> 'deleted'", me.id);
    const extra = await one<{ n: number }>(ctx.db.get("commerce"), "SELECT COUNT(*) AS n FROM points_ledger WHERE account_id = ? AND reason = 'character_slot'", me.id);
    const slots = (tiers[String(me.tier)]?.characterSlots ?? 1) + (extra?.n ?? 0);
    if ((owned?.n ?? 0) >= slots) throw new AppError("payment_required", "character slots exhausted");
    if (await one(core, "SELECT 1 FROM accounts WHERE username = ?", input.username)) throw new AppError("conflict", "username taken");
    const id = newId(ctx.now);
    await batch(core, [
      stmt(
        core,
        "INSERT INTO accounts (id, kind, username, display_name, bio, avatar_key, owner_id, publish_mode, status, created_at, updated_at) VALUES (?, 'character', ?, ?, ?, ?, ?, ?, 'active', ?, ?)",
        id,
        input.username,
        input.displayName,
        input.bio,
        input.avatarKey ?? null,
        me.id,
        input.publishMode,
        ctx.now,
        ctx.now,
      ),
      stmt(core, "INSERT INTO characters (account_id, persona, greeting, nsfw, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", id, input.persona, input.greeting, input.nsfw ? 1 : 0, ctx.now, ctx.now),
    ]);
    // User-created Characters are reviewed by AI before they can post or chat proactively.
    await ctx.jobs.dispatchMany([
      { type: "moderation.scan", subject: "character", id },
      { type: "search.index", postId: `account:${id}` },
    ]);
    return c.json({ id }, 201);
  })
  .patch("/:id", async (c) => {
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const owner = await one<{ owner_id: string }>(ctx.db.get("core"), "SELECT owner_id FROM accounts WHERE id = ? AND kind = 'character'", id);
    if (!owner || owner.owner_id !== me.id) throw new AppError("forbidden");
    const input = await body(c, UpdateCharacter);
    if (input.autopost || input.proactive) {
      const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
      const ent = tiers[String(me.tier)];
      const perDay = Number(input.autopost?.postsPerDay ?? 0);
      if (perDay > (ent?.autoPostsPerDay ?? 0)) throw new AppError("payment_required", "auto-post cap exceeded for this tier");
      if (input.proactive && !ent?.proactiveComments) throw new AppError("payment_required", "proactive comments require a higher tier");
    }
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (input.persona !== undefined) sets.push("persona = ?"), vals.push(input.persona);
    if (input.greeting !== undefined) sets.push("greeting = ?"), vals.push(input.greeting);
    if (input.proactive !== undefined) sets.push("proactive = ?"), vals.push(input.proactive ? 1 : 0);
    if (input.autopost !== undefined) sets.push("autopost = ?"), vals.push(JSON.stringify(input.autopost));
    if (input.nsfw !== undefined) sets.push("nsfw = ?"), vals.push(input.nsfw ? 1 : 0);
    if (input.persona !== undefined) sets.push("review_status = 'pending'");
    if (sets.length) await run(ctx.db.get("core"), `UPDATE characters SET ${sets.join(", ")}, updated_at = ? WHERE account_id = ?`, ...vals, ctx.now, id);
    if (input.publishMode) await run(ctx.db.get("core"), "UPDATE accounts SET publish_mode = ? WHERE id = ?", input.publishMode, id);
    if (input.persona !== undefined) await ctx.jobs.dispatch({ type: "moderation.scan", subject: "character", id });
    return c.body(null, 204);
  });
