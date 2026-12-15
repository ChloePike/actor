import { exportKey, type Job } from "@app/core";
import { privateIdsPage } from "@app/domain/accounts";
import { syncAuthorPrivacy } from "@app/domain/posts";
import { forgetAuthor } from "@app/domain/recommend";
import { jobCtx } from "../ctx.ts";

/**
 * Final account deletion, once the undo period is over (queued by the cron): anonymise the account row, remove content
 * and identities, wipe the UserHub. The account's Characters go with it.
 */
export async function deleteAccount(env: Env, job: Extract<Job, { type: "delete.account" }>): Promise<void> {
  const now = Date.now();
  const a = await env.DB_CORE.prepare("SELECT status, delete_after FROM accounts WHERE id = ?").bind(job.accountId).first<{ status: string; delete_after: number | null }>();
  // Restored within the undo period (or not due yet)
  if (a?.status !== "deleting" || (a.delete_after ?? 0) > now) return;
  const owned = await env.DB_CORE.prepare("UPDATE accounts SET status = 'deleting', delete_after = ? WHERE owner_id = ? AND status <> 'deleted' RETURNING id").bind(now, job.accountId).all<{ id: string }>();
  if (owned.results.length) await jobCtx(env).jobs.dispatchMany(owned.results.map((r) => ({ type: "delete.account" as const, accountId: r.id })));
  await env.DB_CORE.batch([
    env.DB_CORE.prepare("DELETE FROM identities WHERE account_id = ?").bind(job.accountId),
    env.DB_CORE.prepare("UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL").bind(now, job.accountId),
    env.DB_CORE.prepare("DELETE FROM follows WHERE follower_id = ? OR followee_id = ?").bind(job.accountId, job.accountId),
    // Character memory about them; the delete triggers queue their vectors for removal (adapters/memory.ts syncNoteVectors)
    env.DB_CORE.prepare("DELETE FROM memories WHERE user_id = ?").bind(job.accountId),
    env.DB_CORE.prepare("DELETE FROM forgotten WHERE user_id = ?").bind(job.accountId),
    env.DB_CORE.prepare("DELETE FROM relationships WHERE user_id = ?").bind(job.accountId),
    env.DB_CORE.prepare("DELETE FROM episodes WHERE user_id = ?").bind(job.accountId),
    env.DB_CORE.prepare("DELETE FROM ai_user_signals WHERE user_id = ?").bind(job.accountId),
    // A deleted Character: what it kept about people, its feuds and counters; a deleted owner stops paying for slots.
    env.DB_CORE.prepare("DELETE FROM memories WHERE scope = ?").bind(job.accountId),
    env.DB_CORE.prepare("DELETE FROM relationships WHERE character_id = ?").bind(job.accountId),
    env.DB_CORE.prepare("DELETE FROM character_feuds WHERE character_id = ?1 OR opponent_id = ?1").bind(job.accountId),
    env.DB_CORE.prepare("DELETE FROM character_actions WHERE character_id = ?").bind(job.accountId),
    env.DB_CORE.prepare("UPDATE character_slots SET renew = 0 WHERE owner_id = ?").bind(job.accountId),
    env.DB_CORE.prepare("UPDATE topic_followers SET n = MAX(n - 1, 0) WHERE tag IN (SELECT tag FROM account_interests WHERE account_id = ?)").bind(job.accountId),
    env.DB_CORE.prepare("DELETE FROM account_interests WHERE account_id = ?").bind(job.accountId),
    env.DB_CORE.prepare("DELETE FROM post_subscriptions WHERE account_id = ?1 OR subscriber_id = ?1").bind(job.accountId),
    env.DB_CORE.prepare(
      "UPDATE accounts SET status = 'deleted', username = NULL, display_name = '', bio = '', avatar_key = NULL, banner_key = NULL, link_url = NULL, location = NULL, birthday = NULL, muted_words = '[]', pinned_post_id = NULL, delete_after = NULL, updated_at = ? WHERE id = ?",
    ).bind(now, job.accountId),
  ]);
  // Reads the published posts, so it runs before they are removed (a retry after that finds none left to drop).
  await forgetAuthor(jobCtx(env), job.accountId);
  await env.DB_CONTENT.prepare("UPDATE posts SET status = 'removed', updated_at = ? WHERE author_id = ?").bind(now, job.accountId).run();
  await env.JOBS.send({ type: "search.index", postId: `account:${job.accountId}` }, { contentType: "json" });
  await env.USER_HUB.getByName(job.accountId).destroy();
}

/** Data export: writes a JSON archive to the private bucket; the user downloads it through a signed URL (GET /me/exports/:id/url). */
export async function exportAccount(env: Env, job: Extract<Job, { type: "export.account" }>): Promise<void> {
  const [account, posts, ledger] = await Promise.all([
    env.DB_CORE.prepare("SELECT id, username, display_name, bio, created_at FROM accounts WHERE id = ?").bind(job.accountId).first(),
    env.DB_CONTENT.prepare("SELECT id, text, media, created_at FROM posts WHERE author_id = ? AND status = 'published' ORDER BY id").bind(job.accountId).all(),
    env.DB_COMMERCE.prepare("SELECT id, delta, bucket, reason, created_at FROM points_ledger WHERE account_id = ? ORDER BY id").bind(job.accountId).all(),
  ]);
  const exportId = String(Date.now());
  await env.EPISODES.put(exportKey(job.accountId, exportId), JSON.stringify({ account, posts: posts.results, points: ledger.results }), { httpMetadata: { contentType: "application/json" } });
  await env.JOBS.send({ type: "notify", accountId: job.accountId, kind: "export_ready", actorId: job.accountId, subjectId: exportId }, { contentType: "json" });
}

/** Privacy toggle: rewrite posts.author_private in bounded chunks, re-enqueueing until none differ */
export async function postPrivacy(env: Env, job: Extract<Job, { type: "posts.privacy" }>): Promise<void> {
  const ctx = jobCtx(env);
  if (await syncAuthorPrivacy(ctx, job.authorId)) await ctx.jobs.dispatch(job);
}

const BACKFILL_PAGE = 100;

/** One-off backfill of posts.author_private: a page of private accounts per run, then the next page as a new job */
export async function postPrivacyBackfill(env: Env, job: Extract<Job, { type: "posts.privacy_backfill" }>): Promise<void> {
  const ctx = jobCtx(env);
  const ids = await privateIdsPage(ctx, job.after ?? null, BACKFILL_PAGE);
  const last = ids[ids.length - 1];
  await ctx.jobs.dispatchMany([
    ...ids.map((authorId) => ({ type: "posts.privacy" as const, authorId })),
    ...(ids.length === BACKFILL_PAGE && last ? [{ type: "posts.privacy_backfill" as const, after: last }] : []),
  ]);
}
