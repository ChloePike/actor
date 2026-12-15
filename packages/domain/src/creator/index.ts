/** Creator program: gates wallet, payouts, tips, paid messages and drama pricing. */
import { AppError } from "@app/core";
import { one, run } from "@app/db";
import type { Ctx } from "../context.ts";

export type CreatorStatus = "none" | "applied" | "approved" | "rejected" | "suspended";

export async function status(ctx: Ctx, accountId: string): Promise<CreatorStatus> {
  const r = await one<{ status: CreatorStatus }>(ctx.db.get("core"), "SELECT status FROM creator_program WHERE account_id = ?", accountId);
  return r?.status ?? "none";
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

export async function apply(ctx: Ctx, accountId: string): Promise<void> {
  const s = await status(ctx, accountId);
  if (s === "approved" || s === "applied") return;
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
