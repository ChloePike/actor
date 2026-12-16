import { heatPoolNotice, postFailedNotice } from "@app/contracts";
import { sendPush, type Job, type PushSubscriptionKeys } from "@app/core";
import * as push from "@app/domain/push";
import * as system from "@app/domain/system";
import { createT, resolveLocale, type MessageKey } from "@app/i18n";
import { jobCtx } from "../ctx.ts";

/** Longest a push service keeps an undelivered push */
const TTL_SEC = 24 * 3600;
/** Queue delays are capped at 12 hours; a longer quiet window re-queues the digest (push.digest) */
const MAX_DELAY_SEC = 12 * 3600;

async function sendAll(env: Env, subs: PushSubscriptionKeys[], payload: unknown, topic: string | undefined): Promise<void> {
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return;
  const vapid = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT };
  const now = Date.now();
  const results = await Promise.all(subs.map((s) => sendPush(s, payload, vapid, { ttlSec: TTL_SEC, topic, now }).catch(() => "failed" as const)));
  const gone = subs.filter((_, i) => results[i] === "gone").map((s) => s.endpoint);
  if (gone.length) await push.removeGone(jobCtx(env), gone);
}

/** A push for one notification (or chat message), unless the recipient's settings hold or drop it */
export async function pushFor(env: Env, job: { accountId: string; kind: string; actorId: string; subjectId: string }): Promise<void> {
  if (!env.VAPID_PRIVATE_KEY) return;
  const ctx = jobCtx(env);
  const p = await push.plan(ctx, job.accountId, job.kind, job.actorId);
  if (p.action === "hold") {
    await env.JOBS.send({ type: "push.digest", accountId: job.accountId }, { contentType: "json", delaySeconds: Math.min(MAX_DELAY_SEC, Math.ceil((p.until - ctx.now) / 1000)) });
    return;
  }
  if (p.action !== "send") return;
  const t = createT(resolveLocale(p.locale));
  const body = t(`notifications.kind.${job.kind}` as MessageKey, { name: p.actor.name, ...(job.kind === "heat_pool_paid" ? heatPoolNotice(job.subjectId) : {}), ...(job.kind === "post_failed" ? { reason: t(`error.${postFailedNotice(job.subjectId).code}` as MessageKey) } : {}) });
  // One topic per conversation, so a burst of messages replaces itself instead of stacking up
  const topic = job.kind === "message" ? `m${job.subjectId}` : undefined;
  await sendAll(env, p.subscriptions, { title: t("push.title"), body, url: push.pushUrl(job.kind, job.subjectId, p.actor.username), tag: topic ?? job.kind }, topic);
}

export async function pushSend(env: Env, job: Extract<Job, { type: "push.send" }>): Promise<void> {
  await pushFor(env, job);
}

export async function pushDigest(env: Env, job: Extract<Job, { type: "push.digest" }>): Promise<void> {
  const ctx = jobCtx(env);
  const d = await push.digest(ctx, job.accountId);
  if (!d) return;
  if ("until" in d) {
    await env.JOBS.send(job, { contentType: "json", delaySeconds: Math.min(MAX_DELAY_SEC, Math.max(60, Math.ceil((d.until - ctx.now) / 1000))) });
    return;
  }
  const unread = await env.USER_HUB.getByName(job.accountId).unreadSummary();
  const n = unread.notifications + unread.messages;
  if (!n) return;
  const t = createT(resolveLocale(d.locale));
  await sendAll(env, d.subscriptions, { title: t("push.title"), body: t("push.digest", { n }), url: "/notifications", tag: "digest" }, "digest");
}

/**
 * An announcement sent as a push: a page of its audience per run, each account through the same plan as any
 * notification (kind "announcement", in the "system" preference; quiet hours hold or drop it). Opens the home page.
 */
export async function announcementPush(env: Env, job: Extract<Job, { type: "announcement.push" }>): Promise<void> {
  if (!env.VAPID_PRIVATE_KEY) return;
  const ctx = jobCtx(env);
  const page = await system.announcementPushPage(ctx, job.id, job.after);
  if (!page) return;
  for (const accountId of page.accounts) {
    const p = await push.plan(ctx, accountId, "announcement", "");
    if (p.action === "hold") {
      await env.JOBS.send({ type: "push.digest", accountId }, { contentType: "json", delaySeconds: Math.min(MAX_DELAY_SEC, Math.ceil((p.until - ctx.now) / 1000)) });
      continue;
    }
    if (p.action !== "send") continue;
    await sendAll(env, p.subscriptions, { title: page.announcement.title, body: page.announcement.body, url: "/", tag: `a${job.id}` }, `a${job.id}`);
  }
  if (page.next) await ctx.jobs.dispatch({ type: "announcement.push", id: job.id, after: page.next });
}
