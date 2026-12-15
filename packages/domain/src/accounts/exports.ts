import type { DataExportView, ExportPart } from "@app/contracts";
import { AppError } from "@app/core";
import { one, run } from "@app/db";
import type { Ctx } from "../context.ts";

interface ExportRow { id: string; parts: string; status: "pending" | "running" | "done" | "cancelled"; created_at: number }

/** The email address an account signs in with (email OTP first, else Google): where export links are sent */
export async function emailOf(ctx: Ctx, accountId: string): Promise<string | null> {
  const r = await one<{ email: string }>(
    ctx.db.get("core"),
    "SELECT email FROM identities WHERE account_id = ? AND email IS NOT NULL ORDER BY provider = 'email' DESC, created_at LIMIT 1",
    accountId,
  );
  return r?.email ?? null;
}

/** The export being packed, if any */
export async function currentExport(ctx: Ctx, accountId: string): Promise<DataExportView | null> {
  const r = await one<ExportRow>(
    ctx.db.primary("core"),
    "SELECT id, parts, status, created_at FROM data_exports WHERE account_id = ? AND status IN ('pending', 'running') ORDER BY id DESC LIMIT 1",
    accountId,
  );
  if (!r) return null;
  return { id: r.id, parts: JSON.parse(r.parts) as ExportPart[], status: r.status as DataExportView["status"], createdAt: r.created_at, email: await emailOf(ctx, accountId) };
}

/** One export at a time; the archive holds only the chosen parts. */
export async function requestExport(ctx: Ctx, accountId: string, parts: ExportPart[]): Promise<DataExportView> {
  if (await currentExport(ctx, accountId)) throw new AppError("conflict", "export already running");
  const id = String(ctx.now);
  const uniq = [...new Set(parts)];
  await run(ctx.db.primary("core"), "INSERT INTO data_exports (account_id, id, parts, status, created_at) VALUES (?, ?, ?, 'pending', ?)", accountId, id, JSON.stringify(uniq), ctx.now);
  await ctx.jobs.dispatch({ type: "export.account", accountId, exportId: id });
  return { id, parts: uniq, status: "pending", createdAt: ctx.now, email: await emailOf(ctx, accountId) };
}

/** Cancels the export being packed; the job then stores nothing and sends nothing. */
export async function cancelExport(ctx: Ctx, accountId: string): Promise<void> {
  const r = await run(ctx.db.primary("core"), "UPDATE data_exports SET status = 'cancelled', done_at = ? WHERE account_id = ? AND status IN ('pending', 'running')", ctx.now, accountId);
  if (!r.meta.changes) throw new AppError("not_found");
}

/** The job takes a pending export; null when it was cancelled (or already taken by an earlier delivery) */
export async function claimExport(ctx: Ctx, accountId: string, id: string): Promise<ExportPart[] | null> {
  const r = await one<{ parts: string }>(
    ctx.db.primary("core"),
    "UPDATE data_exports SET status = 'running' WHERE account_id = ? AND id = ? AND status IN ('pending', 'running') RETURNING parts",
    accountId,
    id,
  );
  return r ? (JSON.parse(r.parts) as ExportPart[]) : null;
}

/** false when the export was cancelled while it was being packed */
export async function finishExport(ctx: Ctx, accountId: string, id: string): Promise<boolean> {
  const r = await run(ctx.db.primary("core"), "UPDATE data_exports SET status = 'done', done_at = ? WHERE account_id = ? AND id = ? AND status = 'running'", ctx.now, accountId, id);
  return r.meta.changes === 1;
}
