/** Public templates for the creation wizard; the content queue's picture swap and regeneration. */
import type { AiSourceView, CharacterStyle, CharacterTemplate, Page } from "@app/contracts";
import { AppError } from "@app/core";
import { many, one } from "@app/db";
import * as accounts from "../accounts/index.ts";
import * as commerce from "../commerce/index.ts";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as creation from "../creation/index.ts";
import * as posts from "../posts/index.ts";

/**
 * Characters whose owners offer them as templates, most followed first. Only their persona details are copied into
 * the new Character; NSFW, private and only-me Characters are never offered.
 */
export async function templates(ctx: Ctx): Promise<CharacterTemplate[]> {
  const rows = await many<{ account_id: string; persona: string; greeting: string; style: string; topics: string }>(
    ctx.db.get("core"),
    `SELECT c.account_id, c.persona, c.greeting, c.style, c.topics FROM characters c JOIN accounts a ON a.id = c.account_id
      WHERE c.template = 1 AND c.review_status = 'approved' AND c.nsfw = 0 AND a.status = 'active' AND a.is_private = 0 AND a.only_me = 0
      ORDER BY a.followers DESC LIMIT 30`,
  );
  const people = await accounts.summaries(ctx, rows.map((r) => r.account_id));
  return rows.flatMap((r) => {
    const account = people.get(r.account_id);
    return account ? [{ account, persona: r.persona, greeting: r.greeting, style: JSON.parse(r.style) as CharacterStyle[], topics: JSON.parse(r.topics) as string[] }] : [];
  });
}

/** A Character's unused pictures that passed the scan, newest first: what a queued post's picture can be swapped for */
export async function pictures(ctx: Ctx, actorId: string, characterId: string, cursor: string | undefined, limit: number): Promise<Page<AiSourceView>> {
  if (!(await accounts.canManage(ctx, actorId, characterId))) throw new AppError("forbidden");
  return creation.sources(ctx, characterId, cursor, limit, { unused: true });
}

/**
 * A new picture for a queued post of a Character, made from the post's text in the Character's look by the
 * character.repicture job. Paid by the owner like every picture of the Character (`character.generation_points.image`,
 * charged once it passed the scan, within the daily picture cap); a short balance is refused here already.
 */
export async function repicture(ctx: Ctx, actorId: string, postId: string): Promise<void> {
  const p = await posts.queued(ctx, actorId, postId);
  if (!p.text.trim()) throw new AppError("bad_request", "no text to picture");
  const c = await one<{ owner_id: string; ref_images: string; appearance: string }>(
    ctx.db.get("core"),
    "SELECT a.owner_id, c.ref_images, c.appearance FROM accounts a JOIN characters c ON c.account_id = a.id WHERE a.id = ?",
    p.author_id,
  );
  if (!c) throw new AppError("bad_request", "not a Character");
  if (!(JSON.parse(c.ref_images) as string[]).length && !c.appearance.trim()) throw new AppError("character_no_look");
  const points = { ...CONFIG_DEFAULTS["character.generation_points"], ...(await ctx.config.get<Partial<{ image: number }>>("character.generation_points", {})) }.image;
  if ((await commerce.balance(ctx, c.owner_id)).balance < points) throw new AppError("payment_required");
  if (!(await posts.markRepicture(ctx, postId))) throw new AppError("conflict", "already generating");
  await ctx.jobs.dispatch({ type: "character.repicture", characterId: p.author_id, postId, nonce: String(ctx.now) });
}
