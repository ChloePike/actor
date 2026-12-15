import { newId } from "@app/core";
import { many, run } from "@app/db";
import type { Ctx } from "../context.ts";

export async function report(ctx: Ctx, reporterId: string, subject: "post" | "account" | "story" | "episode" | "message", subjectId: string, reason: string): Promise<void> {
  await run(ctx.db.get("content"), "INSERT INTO reports (id, reporter_id, subject, subject_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId(ctx.now), reporterId, subject, subjectId, reason.slice(0, 500), ctx.now);
}

export async function openReports(ctx: Ctx, after: string | null, limit: number) {
  return many<{ id: string; reporter_id: string; subject: string; subject_id: string; reason: string; created_at: number }>(
    ctx.db.get("content"),
    `SELECT id, reporter_id, subject, subject_id, reason, created_at FROM reports WHERE status = 'open' ${after ? "AND id > ?" : ""} ORDER BY id LIMIT ?`,
    ...(after ? [after, limit] : [limit]),
  );
}

export async function resolve(ctx: Ctx, reportId: string, action: "actioned" | "dismissed"): Promise<void> {
  await run(ctx.db.get("content"), "UPDATE reports SET status = ? WHERE id = ?", action, reportId);
}
