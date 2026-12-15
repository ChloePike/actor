import { EXPORT_RETENTION_DAYS, exportKey, type Job } from "@app/core";
import { many } from "@app/db";
import { claimExport, emailOf, finishExport, privateIdsPage } from "@app/domain/accounts";
import { createT, resolveLocale } from "@app/i18n";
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

/** Bounds on the chat history in one archive, so the job stays within a queue consumer's limits */
const EXPORT_MAX_CHATS = 500;
const EXPORT_MAX_MESSAGES = 20_000;

/**
 * Data export (GET/POST/DELETE /me/export): writes a JSON archive of the parts the account chose to the private bucket,
 * then tells it by notification and by email; the download goes through a signed URL (GET /me/exports/:id/url).
 * A cancelled export stores and sends nothing.
 */
export async function exportAccount(env: Env, job: Extract<Job, { type: "export.account" }>): Promise<void> {
  const ctx = jobCtx(env);
  const parts = await claimExport(ctx, job.accountId, job.exportId);
  if (!parts) return;
  const id = job.accountId;
  const all = <T>(db: D1Database, sql: string, ...args: unknown[]) => many<T>(db, sql, ...args);
  const archive: Record<string, unknown> = {
    account: await env.DB_CORE.prepare("SELECT id, username, display_name, bio, location, link_url, time_zone, created_at FROM accounts WHERE id = ?").bind(id).first(),
  };
  if (parts.includes("content")) {
    const [posts, stories, series] = await Promise.all([
      all(env.DB_CONTENT, "SELECT id, kind, text, media, visibility, reply_to, quote_of, location, created_at FROM posts WHERE author_id = ? AND status = 'published' ORDER BY id", id),
      all(env.DB_CONTENT, "SELECT id, media, nsfw, created_at, expires_at FROM stories WHERE author_id = ? ORDER BY id", id),
      all<{ id: string }>(env.DB_CONTENT, "SELECT id, title, synopsis, status, created_at FROM series WHERE owner_id = ? ORDER BY id", id),
    ]);
    const episodes = series.length
      ? await all(env.DB_CONTENT, "SELECT series_id, idx, title, status, duration_ms, created_at FROM episodes WHERE series_id IN (SELECT value FROM json_each(?)) ORDER BY series_id, idx", JSON.stringify(series.map((x) => x.id)))
      : [];
    Object.assign(archive, { posts, stories, series, episodes });
  }
  if (parts.includes("messages")) archive.chats = await chatArchive(env, id);
  if (parts.includes("characters")) {
    const owned = await all<{ id: string }>(
      env.DB_CORE,
      `SELECT a.id, a.username, a.display_name, a.bio, a.created_at, c.persona, c.greeting, c.appearance, c.style_lock, c.nsfw, c.time_zone, c.active_from, c.active_to
         FROM accounts a JOIN characters c ON c.account_id = a.id WHERE a.owner_id = ? AND a.kind = 'character' AND a.status <> 'deleted' ORDER BY a.id`,
      id,
    );
    const assets = owned.length
      ? await all(env.DB_CORE, "SELECT character_id, media_key, kind, tags, created_at FROM character_assets WHERE character_id IN (SELECT value FROM json_each(?)) ORDER BY character_id, id", JSON.stringify(owned.map((c) => c.id)))
      : [];
    Object.assign(archive, { characters: owned, characterAssets: assets });
  }
  if (parts.includes("money")) {
    const [points, orders, subscriptions, payouts, tips] = await Promise.all([
      all(env.DB_COMMERCE, "SELECT id, delta, bucket, reason, ref_type, ref_id, created_at FROM points_ledger WHERE account_id = ? ORDER BY id", id),
      all(env.DB_COMMERCE, "SELECT id, kind, sku, amount_minor, currency, status, created_at, paid_at FROM orders WHERE account_id = ? ORDER BY id", id),
      all(env.DB_COMMERCE, "SELECT id, plan_id, status, current_start, current_end, created_at FROM subscriptions WHERE account_id = ? ORDER BY created_at", id),
      all(env.DB_COMMERCE, "SELECT id, points, amount_minor, currency, fee_minor, status, created_at FROM payouts WHERE account_id = ? ORDER BY id", id),
      all(env.DB_COMMERCE, "SELECT id, from_id, to_id, points, subject, subject_id, note, created_at FROM tips WHERE from_id = ? OR to_id = ? ORDER BY id", id, id),
    ]);
    Object.assign(archive, { points, orders, subscriptions, payouts, tips });
  }
  const key = exportKey(id, job.exportId);
  await env.EPISODES.put(key, JSON.stringify(archive), { httpMetadata: { contentType: "application/json" } });
  // Cancelled while packing: the archive goes and nobody is told.
  if (!(await finishExport(ctx, id, job.exportId))) {
    await env.EPISODES.delete(key);
    return;
  }
  await ctx.jobs.dispatch({ type: "notify", accountId: id, kind: "export_ready", actorId: id, subjectId: job.exportId });
  const [email, account] = await Promise.all([emailOf(ctx, id), env.DB_CORE.prepare("SELECT locale FROM accounts WHERE id = ?").bind(id).first<{ locale: string | null }>()]);
  if (!email) return;
  const t = createT(resolveLocale(account?.locale ?? undefined));
  const vars = { days: EXPORT_RETENTION_DAYS, link: `${env.PUBLIC_ORIGIN}/notifications` };
  await env.EMAIL.send({ from: env.MAIL_FROM, to: email, subject: t("email.exportReady.subject"), text: t("email.exportReady.body", vars) });
}

/** The account's chats (inbox and requests) with what it can still see of each, oldest message first */
async function chatArchive(env: Env, accountId: string): Promise<unknown[]> {
  const hub = env.USER_HUB.getByName(accountId);
  const entries: Array<{ conversationId: string; kind: string; title: string }> = [];
  for (const filter of [null, "requests"] as const) {
    let before: number | null = null;
    for (;;) {
      const page = await hub.conversations(filter, before, 100);
      entries.push(...page.map((e) => ({ conversationId: e.conversationId, kind: e.kind, title: e.title })));
      // Later pages hold only unpinned chats, ordered by their last activity
      const unpinned = page.filter((e) => !e.pinned);
      if (unpinned.length < 100 || entries.length >= EXPORT_MAX_CHATS) break;
      before = unpinned.at(-1)!.updatedAt;
    }
  }
  let left = EXPORT_MAX_MESSAGES;
  const chats: unknown[] = [];
  for (const e of entries.slice(0, EXPORT_MAX_CHATS)) {
    const messages: unknown[] = [];
    let beforeSeq: number | null = null;
    while (left > 0) {
      const { messages: page } = await env.CONVERSATION.getByName(e.conversationId).page(accountId, beforeSeq, Math.min(500, left));
      for (const m of page) if (!m.unsent && !m.system) messages.push({ id: m.id, senderId: m.senderId, text: m.text, media: m.media.map((x) => x.key), createdAt: m.createdAt });
      left -= page.length;
      if (page.length < 500) break;
      beforeSeq = page.at(-1)!.seq;
    }
    chats.push({ ...e, messages: messages.reverse() });
    if (left <= 0) break;
  }
  return chats;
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
