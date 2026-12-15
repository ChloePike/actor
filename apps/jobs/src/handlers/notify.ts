import { newId, type Job } from "@app/core";
import { notificationAllowed } from "@app/domain/accounts";
import { notificationFiltered } from "@app/domain/posts";
import { jobCtx } from "../ctx.ts";
import { pushFor } from "./push.ts";

/**
 * Blocked actors, categories the recipient switched off and replies their content filter drops (muted words, hidden
 * kinds) are dropped here, before waking the UserHub. Delivered notifications also go out as Web Push (quiet hours
 * permitting).
 */
export async function notify(env: Env, job: Extract<Job, { type: "notify" }>): Promise<void> {
  const r = await env.DB_CORE.prepare("SELECT notify_off, EXISTS (SELECT 1 FROM blocks WHERE account_id = ?1 AND target_id = ?2) AS blocked FROM accounts WHERE id = ?1")
    .bind(job.accountId, job.actorId)
    .first<{ notify_off: number; blocked: number }>();
  if (!r || r.blocked || !notificationAllowed(r.notify_off, job.kind)) return;
  if (await notificationFiltered(jobCtx(env), job.accountId, job.kind, job.actorId, job.subjectId)) return;
  const now = Date.now();
  await env.USER_HUB.getByName(job.accountId).notify({ id: newId(now), kind: job.kind, actorId: job.actorId, subjectId: job.subjectId, createdAt: now });
  await pushFor(env, job);
}
