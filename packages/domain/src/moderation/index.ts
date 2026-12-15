import { decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, many, one, placeholders, run, stmt } from "@app/db";
import type { Ctx } from "../context.ts";
import * as stories from "../stories/index.ts";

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

/**
 * Labels of a moderator verdict that cross their admin-configured threshold (moderation.thresholds). NSFW is allowed
 * and flagged by the publisher, so only the configured illegal or abusive labels ever block. A label without a score
 * counts as certain.
 */
export async function blockingLabels(ctx: Ctx, verdict: { labels: string[]; scores?: Record<string, number> }): Promise<string[]> {
  const thresholds = await ctx.config.get<Record<string, number>>("moderation.thresholds", {});
  return verdict.labels.filter((l) => thresholds[l] !== undefined && (verdict.scores?.[l] ?? 1) >= thresholds[l]!);
}

/** AI moderation block log entry, for the admin console */
export async function logBlock(ctx: Ctx, subject: "post" | "character" | "media", subjectId: string, ownerId: string | null, labels: string[]): Promise<void> {
  await run(ctx.db.get("content"), "INSERT INTO moderation_blocks (id, subject, subject_id, owner_id, labels, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId(ctx.now), subject, subjectId, ownerId, JSON.stringify(labels), ctx.now);
}

export async function blocks(ctx: Ctx, cursor: string | undefined, limit: number) {
  const c = decodeCursor(cursor);
  const rows = await many<{ id: string; subject: string; subject_id: string; owner_id: string | null; labels: string; created_at: number }>(
    ctx.db.get("content"),
    `SELECT id, subject, subject_id, owner_id, labels, created_at FROM moderation_blocks ${c ? "WHERE id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    ...(c ? [c[0], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: page.map((r) => ({ ...r, labels: JSON.parse(r.labels) as string[] })), next: rows.length > limit && last ? encodeCursor([last.id]) : null };
}

/** Image key to classify for an upload: the image itself, or a transcoded video's poster frame. null = nothing to scan. */
export async function scanSource(ctx: Ctx, key: string): Promise<{ imageKey: string; ownerId: string } | null> {
  const m = await one<{ kind: string; owner_id: string; status: string; moderation: string | null }>(ctx.db.get("content"), "SELECT kind, owner_id, status, moderation FROM media WHERE key = ?", key);
  if (!m || m.moderation) return null;
  if (m.kind === "image") return { imageKey: key, ownerId: m.owner_id };
  if (m.kind === "video" && m.status === "ready") return { imageKey: `${stories.hlsPrefix(key)}/poster.jpg`, ownerId: m.owner_id };
  return null;
}

export async function markMediaClean(ctx: Ctx, key: string): Promise<void> {
  await run(ctx.db.get("content"), "UPDATE media SET moderation = 'ok' WHERE key = ?", key);
}

/**
 * Take down a blocked upload: the Story that claimed it, or else the uploader's (and their Characters') published
 * posts and avatars or banners that use it. The objects are deleted by a media.delete job and the uploader is
 * notified.
 */
export async function takeDownMedia(ctx: Ctx, key: string, labels: string[]): Promise<void> {
  const content = ctx.db.get("content");
  const m = await one<{ kind: string; owner_id: string }>(content, "SELECT kind, owner_id FROM media WHERE key = ?", key);
  if (!m) return;
  await logBlock(ctx, "media", key, m.owner_id, labels);
  const story = await stories.byMedia(ctx, key);
  if (story) {
    await stories.purge(ctx, [story.id]);
  } else {
    const core = ctx.db.get("core");
    const owned = await many<{ id: string }>(core, "SELECT id FROM accounts WHERE id = ? UNION ALL SELECT id FROM accounts WHERE owner_id = ? LIMIT 90", m.owner_id, m.owner_id);
    const ids = owned.map((a) => a.id);
    // posts_author only covers published top-level posts; replies and scheduled posts are not searched here.
    const affected = `author_id IN (${placeholders(ids.length)}) AND status = 'published' AND kind <> 'reply' AND instr(media, ?) > 0`;
    // Read before the update so the recommendation vectors of the posts taken down can be dropped.
    const removed = await many<{ id: string }>(content, `SELECT id FROM posts WHERE ${affected}`, ...ids, JSON.stringify(key));
    await Promise.all([
      batch(content, [
        stmt(content, "UPDATE media SET moderation = 'blocked' WHERE key = ?", key),
        stmt(content, `UPDATE posts SET status = 'removed', updated_at = ? WHERE ${affected}`, ctx.now, ...ids, JSON.stringify(key)),
      ]),
      run(
        core,
        `UPDATE accounts SET avatar_key = CASE WHEN avatar_key = ? THEN NULL ELSE avatar_key END, banner_key = CASE WHEN banner_key = ? THEN NULL ELSE banner_key END
          WHERE id IN (${placeholders(ids.length)}) AND (avatar_key = ? OR banner_key = ?)`,
        key,
        key,
        ...ids,
        key,
        key,
      ),
    ]);
    await ctx.jobs.dispatchMany([
      { type: "media.delete", keys: [key], prefixes: m.kind === "video" ? [`${stories.hlsPrefix(key)}/`] : [] },
      ...removed.map((p) => ({ type: "recommend.index" as const, subject: "post" as const, id: p.id })),
    ]);
  }
  await ctx.jobs.dispatch({ type: "notify", accountId: m.owner_id, kind: "media_blocked", actorId: "", subjectId: key });
}
