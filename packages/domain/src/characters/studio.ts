/** Public templates for the creation wizard. */
import type { CharacterStyle, CharacterTemplate } from "@app/contracts";
import { AppError } from "@app/core";
import { many, one } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";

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
