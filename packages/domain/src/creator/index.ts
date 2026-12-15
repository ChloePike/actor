/** Creator program: gates wallet, payouts, tips, paid messages and drama pricing. */
import type { CreatorStatus } from "@app/contracts";
import { AppError } from "@app/core";
import { many, one, placeholders, run } from "@app/db";
import type { TierEntitlements } from "../config/index.ts";
import type { Ctx } from "../context.ts";

export type { CreatorStatus };

export async function status(ctx: Ctx, accountId: string): Promise<CreatorStatus> {
  const r = await one<{ status: CreatorStatus }>(ctx.db.get("core"), "SELECT status FROM creator_program WHERE account_id = ?", accountId);
  return r?.status ?? "none";
}

/** Which of these accounts are approved creators (and so can receive tips) */
export async function approvedAmong(ctx: Ctx, ids: string[]): Promise<Set<string>> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Set();
  const rows = await many<{ account_id: string }>(ctx.db.get("core"), `SELECT account_id FROM creator_program WHERE account_id IN (${placeholders(uniq.length)}) AND status = 'approved'`, ...uniq);
  return new Set(rows.map((r) => r.account_id));
}

/** Guard for creator-only actions; the client routes the error code to the join page */
export async function requireCreator(ctx: Ctx, accountId: string): Promise<void> {
  if ((await status(ctx, accountId)) !== "approved") throw new AppError("creator_program_required", "creator program required");
}

/** Payouts stay open after removal from the program: earned balance can still be withdrawn */
export async function requireCanWithdraw(ctx: Ctx, accountId: string): Promise<void> {
  const s = await status(ctx, accountId);
  if (s !== "approved" && s !== "suspended") throw new AppError("creator_program_required", "creator program required");
}

/** Joining requires a tier with monetization (Blue); the other criteria are checked in manual review */
export async function apply(ctx: Ctx, accountId: string): Promise<void> {
  const s = await status(ctx, accountId);
  if (s === "approved" || s === "applied") return;
  const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
  if (!tiers[String(ctx.viewer?.tier ?? 0)]?.monetization) throw new AppError("payment_required", "creator program requires a higher tier");
  await run(
    ctx.db.get("core"),
    `INSERT INTO creator_program (account_id, status, applied_at) VALUES (?, 'applied', ?)
     ON CONFLICT(account_id) DO UPDATE SET status = 'applied', applied_at = excluded.applied_at, decided_at = NULL, note = NULL`,
    accountId,
    ctx.now,
  );
}

export async function decide(ctx: Ctx, adminId: string, accountId: string, approve: boolean, note?: string): Promise<void> {
  await run(ctx.db.get("core"), "UPDATE creator_program SET status = ?, decided_at = ?, decided_by = ?, note = ? WHERE account_id = ?", approve ? "approved" : "rejected", ctx.now, adminId, note ?? null, accountId);
}
