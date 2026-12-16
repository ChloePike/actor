import * as analytics from "@app/domain/analytics";
import type { Job } from "@app/core";
import { dueDeletions, usernames } from "@app/domain/accounts";
import { settle as settleBoosts } from "@app/domain/boost";
import { dueAutoposts, dueRounds, slotTick } from "@app/domain/characters";
import { overduePayouts, subscriptionTick } from "@app/domain/commerce";
import { dueHeatPool, pruneHeat } from "@app/domain/creator";
import { expireQuarantine } from "@app/domain/moderation";
import { refreshGrowth } from "@app/domain/graph";
import { publishDue } from "@app/domain/posts";
import { sweepExpired } from "@app/domain/stories";
import { notifyStaff } from "@app/domain/system";
import { refreshLists } from "@app/domain/publiccache";
import { refreshScores as refreshTopicScores } from "@app/domain/topics";
import { LOCALES } from "@app/i18n";
import { jobCtx } from "./ctx.ts";
import { drainImageScans } from "./handlers/moderation.ts";
import { refreshSeries } from "./handlers/media.ts";

/** Every minute: publish due posts and episodes; end boosts that are served out or out of time. */
export async function everyMinute(env: Env): Promise<void> {
  const now = Date.now();
  await publishDue(jobCtx(env));
  await settleBoosts(jobCtx(env));
  await drainImageScans(env);
  const episodes = await env.DB_CONTENT.prepare("SELECT id FROM episodes WHERE status = 'ready' AND publish_at <= ? LIMIT 100").bind(now).all<{ id: string }>();
  for (const e of episodes.results) {
    await env.DB_CONTENT.prepare("UPDATE episodes SET status = 'published' WHERE id = ? AND status = 'ready'").bind(e.id).run();
    await refreshSeries(env, e.id);
  }
}

/**
 * Every 10 minutes: trending scores (posts, series, topics), the weekly drama chart, story and subscription expiry,
 * account deletions past their undo period, extra Character slot renewals, Character auto-posts, proactive rounds and
 * initiated messages;
 * once an hour (the run in the first 10 minutes) the Characters growth ranking, the dashboard rollup and the previous
 * month's creator heat pool when it has not run; old heat pool rows a slice at a time.
 */
export async function everyTenMinutes(env: Env): Promise<void> {
  const now = Date.now();
  const since = now - 48 * 3600_000;
  // Gravity-style decay without math functions: engagement / (age_hours + 2)^2. Boosts add nothing here: bought reach
  // is only shown in labeled promoted slots (recommend.buildList), never as organic rank.
  await env.DB_CONTENT.prepare(
    `UPDATE posts SET score =
       (likes * 2.0 + replies * 3.0 + reposts * 4.0 + views * 0.02)
       / (((?1 - created_at) / 3600000.0 + 2) * ((?1 - created_at) / 3600000.0 + 2))
     WHERE status = 'published' AND kind IN ('post', 'quote') AND (created_at > ?2 OR boost_until > ?2)`,
  )
    .bind(now, since)
    .run();
  await env.DB_CONTENT.prepare(
    `UPDATE series SET score = (followers * 3.0 + views * 0.05) / (((?1 - COALESCE(last_episode_at, created_at)) / 86400000.0 + 1)) WHERE status IN ('ongoing', 'completed')`,
  )
    .bind(now)
    .run();
  // Weekly drama chart: plays of the last 7 UTC days (today included); days are kept 60 days for the studio stats
  const weekStart = Math.floor(now / 86_400_000) - 6;
  await env.DB_CONTENT.batch([
    env.DB_CONTENT.prepare(
      `UPDATE series SET week_views = COALESCE((SELECT SUM(views) FROM series_views_daily d WHERE d.series_id = series.id AND d.day >= ?1), 0)
        WHERE week_views > 0 OR id IN (SELECT series_id FROM series_views_daily WHERE day >= ?1)`,
    ).bind(weekStart),
    env.DB_CONTENT.prepare("DELETE FROM series_views_daily WHERE day < ?").bind(weekStart - 53),
  ]);
  await refreshTopicScores(jobCtx(env));
  // After the scores: the signed-out lists in KV are built from them
  await refreshLists(jobCtx(env), Object.keys(LOCALES));
  if (new Date(now).getUTCMinutes() < 10) {
    await refreshGrowth(jobCtx(env));
    await analytics.hourly(jobCtx(env));
    await dueHeatPool(jobCtx(env));
  }
  await pruneHeat(jobCtx(env));
  await costAlerts(env);
  await payoutAlerts(jobCtx(env));
  await sweepStories(env);
  await expireQuarantine(jobCtx(env));
  await subscriptionTick(jobCtx(env));
  const due = await dueDeletions(jobCtx(env), 100);
  if (due.length) await env.JOBS.sendBatch(due.map((accountId) => ({ body: { type: "delete.account" as const, accountId }, contentType: "json" as const })));
  await slotTick(jobCtx(env));

  const ctx = jobCtx(env);
  const rounds = await dueRounds(ctx);
  // Rounds are spread over the slot so a burst of Characters does not hit the model at once.
  const spread = () => Math.floor(Math.random() * 540);
  const jobs: MessageSendRequest<Job>[] = [
    ...(await dueAutoposts(ctx)).map((d) => ({ body: { type: "character.autopost" as const, ...d }, contentType: "json" as const })),
    ...rounds.interact.map((characterId) => ({ body: { type: "character.interact" as const, characterId }, contentType: "json" as const, delaySeconds: spread() })),
    ...rounds.initiate.map((characterId) => ({ body: { type: "character.initiate" as const, characterId }, contentType: "json" as const, delaySeconds: spread() })),
  ];
  for (let i = 0; i < jobs.length; i += 100) await env.JOBS.sendBatch(jobs.slice(i, i + 100));
}

/**
 * Purge expired Stories with their views and media, a bounded batch at a time so one run stays well inside the cron's
 * CPU and D1 limits; whatever is left is picked up by the next run.
 */
async function sweepStories(env: Env): Promise<void> {
  const ctx = jobCtx(env);
  for (let i = 0; i < 10; i++) {
    const r = await sweepExpired(ctx);
    if (!r.more) return;
  }
}

/** Payout requests waiting past payout.review_days business days go to the staff inbox once each */
async function payoutAlerts(ctx: ReturnType<typeof jobCtx>): Promise<void> {
  const late = await overduePayouts(ctx);
  if (!late.length) return;
  const names = await usernames(ctx, late.map((p) => p.accountId));
  await notifyStaff(ctx, late.map((p) => ({ area: "payouts" as const, notice: { kind: "payout_overdue" as const, payoutId: p.id, days: p.days, account: { id: p.accountId, username: names.get(p.accountId) ?? null } } })));
}

/**
 * Budget overruns found this run go to the staff inbox and are emailed once each (cost_alerts dedupes per day and
 * scope).
 */
async function costAlerts(env: Env): Promise<void> {
  const ctx = jobCtx(env);
  const fresh = await analytics.checkBudgets(ctx);
  if (!fresh.length) return;
  await notifyStaff(
    ctx,
    fresh.map((a) => ({
      area: "costs" as const,
      notice: a.character ? { kind: "cost_character" as const, day: a.day, cost: a.cost, limit: a.limit, character: a.character } : { kind: "cost_total" as const, day: a.day, cost: a.cost, limit: a.limit },
    })),
  );
  await ctx.jobs.dispatchMany(
    fresh.map((a) => ({ type: "email.staff_alert" as const, kind: a.scope === "total" ? ("cost_total" as const) : ("cost_character" as const), day: a.day, cost: a.cost, limit: a.limit, character: a.character ? (a.character.username ? `@${a.character.username}` : a.character.id) : undefined })),
  );
}
