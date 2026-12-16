import { newId, type Job } from "@app/core";
import { notificationAllowed, notificationGroupKey, notificationGroupsPeople } from "@app/domain/accounts";
import { notificationFiltered } from "@app/domain/posts";
import { jobCtx } from "../ctx.ts";
import { pushFor } from "./push.ts";

export type NotifyJob = Extract<Job, { type: "notify" }>;

/**
 * One queue batch of `notify` jobs. They are grouped by recipient so a popular account costs one filter lookup and one
 * UserHub call per batch, not one per like or follow; the hub folds likes of one post into one frame. Blocked actors,
 * categories the recipient switched off and replies their content filter drops (muted words, hidden kinds) are dropped
 * here, before waking the UserHub. Delivered notifications also go out as Web Push (quiet hours permitting), one push
 * per group of likes. Returns the jobs whose recipient failed, for the queue to retry.
 */
export async function notifyBatch(env: Env, jobs: NotifyJob[]): Promise<Set<NotifyJob>> {
  const byAccount = new Map<string, NotifyJob[]>();
  for (const j of jobs) byAccount.set(j.accountId, [...(byAccount.get(j.accountId) ?? []), j]);
  const failed = new Set<NotifyJob>();
  await Promise.all(
    [...byAccount].map(async ([accountId, list]) => {
      try {
        await deliver(env, accountId, list);
      } catch (e) {
        for (const j of list) failed.add(j);
        throw e;
      }
    }),
  ).catch(() => undefined);
  return failed;
}

async function deliver(env: Env, accountId: string, list: NotifyJob[]): Promise<void> {
  const actors = [...new Set(list.map((j) => j.actorId))];
  const marks = actors.map(() => "?").join(", ");
  const [prefs, blocks] = await env.DB_CORE.batch<{ notify_off: number } & { target_id: string }>([
    env.DB_CORE.prepare("SELECT notify_off FROM accounts WHERE id = ?").bind(accountId),
    env.DB_CORE.prepare(`SELECT target_id FROM blocks WHERE account_id = ? AND target_id IN (${marks})`).bind(accountId, ...actors),
  ]);
  const account = prefs!.results[0];
  if (!account) return;
  const blocked = new Set(blocks!.results.map((r) => r.target_id));
  const ctx = jobCtx(env);
  const kept: NotifyJob[] = [];
  for (const j of list) {
    if (blocked.has(j.actorId) || !notificationAllowed(account.notify_off, j.kind)) continue;
    if (await notificationFiltered(ctx, accountId, j.kind, j.actorId, j.subjectId)) continue;
    kept.push(j);
  }
  if (!kept.length) return;
  const now = Date.now();
  await env.USER_HUB.getByName(accountId).notifyMany(kept.map((j, i) => ({ id: newId(now + i), kind: j.kind, actorId: j.actorId, subjectId: j.subjectId, createdAt: now })));
  const pushed = new Set<string>();
  for (const j of kept) {
    const group = notificationGroupsPeople(j.kind) ? notificationGroupKey(j.kind, j.actorId, j.subjectId) : null;
    if (group && pushed.has(group)) continue;
    if (group) pushed.add(group);
    await pushFor(env, j);
  }
}
