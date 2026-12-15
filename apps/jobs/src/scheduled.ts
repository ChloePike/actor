import { subscriptionTick } from "@app/domain/commerce";
import { afterPublish } from "@app/domain/posts";
import { sweepExpired } from "@app/domain/stories";
import { refreshScores as refreshTopicScores } from "@app/domain/topics";
import { jobCtx } from "./ctx.ts";
import { refreshSeries } from "./handlers/media.ts";

/** Every minute: publish due posts and episodes. */
export async function everyMinute(env: Env): Promise<void> {
  const now = Date.now();
  const due = await env.DB_CONTENT.prepare("SELECT id, author_id, reply_to FROM posts WHERE status = 'scheduled' AND publish_at <= ? LIMIT 200").bind(now).all<{ id: string; author_id: string; reply_to: string | null }>();
  if (due.results.length) {
    await env.DB_CONTENT.batch(due.results.map((p) => env.DB_CONTENT.prepare("UPDATE posts SET status = 'published', created_at = ?, updated_at = ? WHERE id = ?").bind(now, now, p.id)));
    const ctx = jobCtx(env);
    for (const p of due.results) await afterPublish(ctx, p.id, p.author_id, p.reply_to);
  }
  const episodes = await env.DB_CONTENT.prepare("SELECT id FROM episodes WHERE status = 'ready' AND publish_at <= ? LIMIT 100").bind(now).all<{ id: string }>();
  for (const e of episodes.results) {
    await env.DB_CONTENT.prepare("UPDATE episodes SET status = 'published' WHERE id = ?").bind(e.id).run();
    await refreshSeries(env, e.id);
  }
}

/** Every 10 minutes: trending scores (posts, series, topics), story and subscription expiry, Character auto-post scheduling. */
export async function everyTenMinutes(env: Env): Promise<void> {
  const now = Date.now();
  const since = now - 48 * 3600_000;
  // Gravity-style decay without math functions: engagement / (age_hours + 2)^2, plus a flat boost bonus.
  await env.DB_CONTENT.prepare(
    `UPDATE posts SET score =
       (likes * 2.0 + replies * 3.0 + reposts * 4.0 + views * 0.02)
       / (((?1 - created_at) / 3600000.0 + 2) * ((?1 - created_at) / 3600000.0 + 2))
       + CASE WHEN boost_until > ?1 THEN 50 ELSE 0 END
     WHERE status = 'published' AND kind IN ('post', 'quote') AND (created_at > ?2 OR boost_until > ?2)`,
  )
    .bind(now, since)
    .run();
  await env.DB_CONTENT.prepare(
    `UPDATE series SET score = (followers * 3.0 + views * 0.05) / (((?1 - COALESCE(last_episode_at, created_at)) / 86400000.0 + 1)) WHERE status IN ('ongoing', 'completed')`,
  )
    .bind(now)
    .run();
  await refreshTopicScores(jobCtx(env));
  await sweepStories(env);
  await subscriptionTick(jobCtx(env));

  const chars = await env.DB_CORE.prepare("SELECT account_id, autopost FROM characters WHERE review_status = 'approved' AND autopost <> '{}' LIMIT 500").all<{ account_id: string; autopost: string }>();
  const jobs = [];
  for (const c of chars.results) {
    const plan = JSON.parse(c.autopost) as { postsPerDay?: number };
    const perDay = Math.min(plan.postsPerDay ?? 0, 24);
    // 144 ten-minute slots per day; spread posts evenly per Character.
    if (perDay > 0 && hashSlot(c.account_id, now) % Math.floor(144 / perDay) === 0) jobs.push({ body: { type: "character.autopost" as const, characterId: c.account_id, kind: "post" as const }, contentType: "json" as const });
  }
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

function hashSlot(id: string, now: number): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h + Math.floor(now / 600_000));
}
