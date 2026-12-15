import type { ModeratedKind, ModerationTarget, Page, ReportSubject, ReportView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, many, one, placeholders, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";

/** reporter_id of reports filed by the AI scan, so its blocks land in the same queue as user reports */
export const SYSTEM_REPORTER = "system";

export async function report(ctx: Ctx, reporterId: string, subject: ReportSubject, subjectId: string, reason: string): Promise<void> {
  await run(ctx.db.get("content"), "INSERT INTO reports (id, reporter_id, subject, subject_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId(ctx.now), reporterId, subject, subjectId, reason.slice(0, 500), ctx.now);
}

interface ReportRow { id: string; reporter_id: string; subject: ReportSubject; subject_id: string; reason: string; created_at: number }
interface Media { key: string; kind: "image" | "video"; poster?: string | null }

/** Open reports, oldest first, each with a preview of what was reported. Cursor = report id. */
export async function queue(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<ReportView>> {
  const c = decodeCursor(cursor);
  const db = ctx.db.primary("content");
  const rows = await many<ReportRow>(
    db,
    `SELECT id, reporter_id, subject, subject_id, reason, created_at FROM reports WHERE status = 'open' ${c ? "AND id > ?" : ""} ORDER BY id LIMIT ?`,
    ...(c ? [c[0], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const targets = await loadTargets(ctx, page);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      id: r.id,
      reporterId: r.reporter_id === SYSTEM_REPORTER ? null : r.reporter_id,
      subject: r.subject,
      subjectId: r.subject_id,
      reason: r.reason,
      createdAt: r.created_at,
      target: targets.get(`${r.subject}:${r.subject_id}`) ?? null,
    })),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}

const ids = (rows: ReportRow[], subject: ReportSubject) => [...new Set(rows.filter((r) => r.subject === subject).map((r) => r.subject_id))];

/** One query per subject kind on the page, plus one for author handles. A page holds at most 100 reports. */
async function loadTargets(ctx: Ctx, rows: ReportRow[]): Promise<Map<string, ModerationTarget>> {
  const db = ctx.db.primary("content");
  const postIds = ids(rows, "post");
  const storyIds = ids(rows, "story");
  const episodeIds = ids(rows, "episode");
  const accountIds = ids(rows, "account");
  const [posts, stories, episodes] = await Promise.all([
    postIds.length ? many<{ id: string; author_id: string; text: string; media: string; status: string }>(db, `SELECT id, author_id, text, media, status FROM posts WHERE id IN (${placeholders(postIds.length)})`, ...postIds) : [],
    storyIds.length ? many<{ id: string; author_id: string; media: string; removed_at: number | null }>(db, `SELECT id, author_id, media, removed_at FROM stories WHERE id IN (${placeholders(storyIds.length)})`, ...storyIds) : [],
    episodeIds.length
      ? many<{ id: string; title: string; status: string; poster_key: string | null; owner_id: string }>(
          db,
          `SELECT e.id, e.title, e.status, e.poster_key, s.owner_id FROM episodes e JOIN series s ON s.id = e.series_id WHERE e.id IN (${placeholders(episodeIds.length)})`,
          ...episodeIds,
        )
      : [],
  ]);
  const accts = accountIds.length
    ? await many<{ id: string; username: string | null; display_name: string; avatar_key: string | null; status: string }>(
        ctx.db.primary("core"),
        `SELECT id, username, display_name, avatar_key, status FROM accounts WHERE id IN (${placeholders(accountIds.length)})`,
        ...accountIds,
      )
    : [];
  const handles = await accounts.usernames(ctx, [...posts.map((p) => p.author_id), ...stories.map((s) => s.author_id), ...episodes.map((e) => e.owner_id)]);
  const author = (id: string) => ({ id, username: handles.get(id) ?? null });
  const preview = (m: Media | undefined) => (!m ? null : m.kind === "image" ? ctx.media.publicUrl(m.key) : m.poster ? ctx.media.publicUrl(m.poster) : null);

  const out = new Map<string, ModerationTarget>();
  for (const p of posts) {
    out.set(`post:${p.id}`, { kind: "post", id: p.id, author: author(p.author_id), text: p.text, mediaUrl: preview((JSON.parse(p.media) as Media[])[0]), removed: p.status === "removed" });
  }
  for (const s of stories) {
    out.set(`story:${s.id}`, { kind: "story", id: s.id, author: author(s.author_id), text: "", mediaUrl: preview(JSON.parse(s.media) as Media), removed: s.removed_at !== null });
  }
  for (const e of episodes) {
    out.set(`episode:${e.id}`, { kind: "episode", id: e.id, author: author(e.owner_id), text: e.title, mediaUrl: e.poster_key ? ctx.media.episodePosterUrl(e.id) : null, removed: e.status === "removed" });
  }
  for (const a of accts) {
    out.set(`account:${a.id}`, { kind: "account", id: a.id, author: { id: a.id, username: a.username }, text: a.display_name, mediaUrl: a.avatar_key ? ctx.media.publicUrl(a.avatar_key) : null, removed: a.status === "suspended" });
  }
  return out;
}

export async function resolve(ctx: Ctx, reportId: string, action: "actioned" | "dismissed"): Promise<void> {
  const r = await run(ctx.db.get("content"), "UPDATE reports SET status = ? WHERE id = ? AND status = 'open'", action, reportId);
  if (!r.meta.changes) throw new AppError("not_found");
}

export async function openReportCount(ctx: Ctx, subject: ReportSubject, subjectId: string): Promise<number> {
  const r = await one<{ n: number }>(ctx.db.get("content"), "SELECT COUNT(*) AS n FROM reports WHERE subject = ? AND subject_id = ? AND status = 'open'", subject, subjectId);
  return r?.n ?? 0;
}

/**
 * Staff takedown and restore. Removal hides the item everywhere it is read (every read filters on status / removed_at);
 * restore puts it back where it was. Open reports on the item are closed as actioned on removal.
 */
export async function setRemoved(ctx: Ctx, kind: ModeratedKind, id: string, removed: boolean): Promise<void> {
  const db = ctx.db.primary("content");
  const closeReports = stmt(db, "UPDATE reports SET status = 'actioned' WHERE subject = ? AND subject_id = ? AND status = 'open'", kind, id);
  if (kind === "post") {
    const p = await one<{ status: string }>(db, "SELECT status FROM posts WHERE id = ?", id);
    if (!p) throw new AppError("not_found");
    // Only published posts are taken down, so restore always returns to published.
    const set = removed
      ? stmt(db, "UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ? AND status = 'published'", ctx.now, id)
      : stmt(db, "UPDATE posts SET status = 'published', updated_at = ? WHERE id = ? AND status = 'removed'", ctx.now, id);
    await batch(db, removed ? [set, closeReports] : [set]);
    // The search index drops or re-adds the post based on its status
    await ctx.jobs.dispatch({ type: "search.index", postId: id });
    return;
  }
  if (kind === "story") {
    const s = await one(db, "SELECT 1 FROM stories WHERE id = ?", id);
    if (!s) throw new AppError("not_found");
    const set = stmt(db, "UPDATE stories SET removed_at = ? WHERE id = ?", removed ? ctx.now : null, id);
    await batch(db, removed ? [set, closeReports] : [set]);
    return;
  }
  const e = await one<{ series_id: string }>(db, "SELECT series_id FROM episodes WHERE id = ?", id);
  if (!e) throw new AppError("not_found");
  // Restore follows the transcoder's rule: published once due, ready while scheduled, failed if never transcoded.
  const set = removed
    ? stmt(db, "UPDATE episodes SET status = 'removed' WHERE id = ?", id)
    : stmt(
        db,
        "UPDATE episodes SET status = CASE WHEN hls_key IS NULL THEN 'failed' WHEN publish_at IS NULL OR publish_at <= ? THEN 'published' ELSE 'ready' END WHERE id = ? AND status = 'removed'",
        ctx.now,
        id,
      );
  const count = stmt(db, "UPDATE series SET episodes = (SELECT COUNT(*) FROM episodes WHERE series_id = ?1 AND status = 'published'), updated_at = ?2 WHERE id = ?1", e.series_id, ctx.now);
  await batch(db, removed ? [set, count, closeReports] : [set, count]);
}
