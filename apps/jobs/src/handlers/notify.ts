import { newId, type Job } from "@app/core";

export async function notify(env: Env, job: Extract<Job, { type: "notify" }>): Promise<void> {
  const blocked = await env.DB_CORE.prepare("SELECT 1 FROM blocks WHERE account_id = ? AND target_id = ?").bind(job.accountId, job.actorId).first();
  if (blocked) return;
  const now = Date.now();
  await env.USER_HUB.getByName(job.accountId).notify({ id: newId(now), kind: job.kind, actorId: job.actorId, subjectId: job.subjectId, createdAt: now });
}
