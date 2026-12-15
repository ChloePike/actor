import { AppError, sha256Hex } from "@app/core";
import { many, placeholders } from "@app/db";
import type { Context } from "hono";
import type { AppEnv } from "./app.ts";

/**
 * Open (or reopen) the DM between two accounts. Its conversation ID is derived from the two account IDs, so opening
 * it twice returns the same object. Refused when either account is inactive or the other one blocked the actor.
 */
export async function openDm(c: Context<AppEnv>, meId: string, otherId: string): Promise<string> {
  if (otherId === meId) throw new AppError("bad_request");
  const ctx = c.get("ctx");
  const rows = await many<{ id: string; kind: "human" | "character" }>(ctx.db.get("core"), `SELECT id, kind FROM accounts WHERE id IN (${placeholders(2)}) AND status = 'active'`, meId, otherId);
  if (rows.length !== 2) throw new AppError("not_found");
  const blocked = await ctx.db.get("core").prepare("SELECT 1 FROM blocks WHERE account_id = ? AND target_id = ? AND kind = 'block'").bind(otherId, meId).first();
  if (blocked) throw new AppError("forbidden");
  const id = "dm-" + (await sha256Hex([meId, otherId].sort().join(":"))).slice(0, 32);
  await c.env.CONVERSATION.getByName(id).init(id, rows.map((r) => ({ accountId: r.id, kind: r.kind })));
  return id;
}
