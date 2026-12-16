import { REPORT_REASONS, type DoneReportView, type ModeratedKind, type ModerationCounts, type ModerationTarget, type Page, type ReportSubject, type ReportView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, episodeCounterKey, newId, type Moderator } from "@app/core";
import { batch, many, one, placeholders, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import * as chat from "../chat/index.ts";
import type { Ctx } from "../context.ts";
import * as stories from "../stories/index.ts";
import { recordTakedown } from "./penalties.ts";
import { keptForReview, reviewBlock, type Held } from "./review.ts";
import { isCheckedSubject } from "./reportcheck.ts";
import { spamLabels } from "./spam.ts";

/** reporter_id of reports filed by the AI scan, so its blocks land in the same queue as user reports */
export const SYSTEM_REPORTER = "system";

export async function report(ctx: Ctx, reporterId: string, subject: ReportSubject, subjectId: string, reason: string): Promise<void> {
  // The first open report on an item asks for an AI check of it (a verdict for staff; nothing is taken down by it)
  const check = isCheckedSubject(subject) && (await ctx.config.get<boolean>("moderation.check_on_report", true)) && (await openReportCount(ctx, subject, subjectId)) === 0;
  await run(ctx.db.get("content"), "INSERT INTO reports (id, reporter_id, subject, subject_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId(ctx.now), reporterId, subject, subjectId, reason.slice(0, 500), ctx.now);
  if (check) await ctx.jobs.dispatch({ type: "moderation.report_check", subject: subject as Extract<ReportSubject, "post" | "story" | "comment" | "account" | "series" | "episode">, id: subjectId });
}

interface ReportRow { id: string; reporter_id: string; subject: ReportSubject; subject_id: string; reason: string; created_at: number }
interface Media { key: string; kind: "image" | "video"; poster?: string | null }

export interface ReportFilter {
  /** A report reason code, or "ai" for reports the AI scan filed */
  reason?: string;
  /** A subject id, or @username: reports on that account and on its posts */
  q?: string;
}

/** Open reports, oldest first, each with a preview of what was reported. Cursor = report id. */
export async function queue(ctx: Ctx, cursor: string | undefined, limit: number, f: ReportFilter = {}): Promise<Page<ReportView>> {
  const c = decodeCursor(cursor);
  const db = ctx.db.primary("content");
  const where = ["status = 'open'"];
  const args: unknown[] = [];
  if (f.reason === "ai") {
    where.push("reporter_id = ?");
    args.push(SYSTEM_REPORTER);
  } else if (f.reason) {
    where.push("reason = ?");
    args.push(f.reason);
  }
  if (f.q) {
    if (f.q.startsWith("@")) {
      const a = await one<{ id: string }>(ctx.db.get("core"), "SELECT id FROM accounts WHERE username = ?", f.q.slice(1).toLowerCase());
      if (!a) return { items: [], next: null };
      where.push("((subject = 'account' AND subject_id = ?) OR (subject = 'post' AND subject_id IN (SELECT id FROM posts WHERE author_id = ?)))");
      args.push(a.id, a.id);
    } else {
      where.push("subject_id = ?");
      args.push(f.q);
    }
  }
  if (c) {
    where.push("id > ?");
    args.push(c[0]);
  }
  const rows = await many<ReportRow>(db, `SELECT id, reporter_id, subject, subject_id, reason, created_at FROM reports WHERE ${where.join(" AND ")} ORDER BY id LIMIT ?`, ...args, limit + 1);
  const page = rows.slice(0, limit);
  const targets = await loadTargets(ctx, page);
  const subjects = [...new Set(page.map((r) => `${r.subject}:${r.subject_id}`))];
  const authors = [...new Set(page.flatMap((r) => targets.get(`${r.subject}:${r.subject_id}`)?.author?.id ?? []))];
  const blockable = page.filter((r) => r.subject === "post" || r.subject === "comment");
  const [counts, blocks, checks, strikes] = await Promise.all([
    subjects.length
      ? many<{ k: string; n: number }>(
          db,
          `SELECT r.subject || ':' || r.subject_id AS k, COUNT(*) AS n FROM json_each(?) j
           JOIN reports r ON r.subject = json_extract(j.value, '$[0]') AND r.subject_id = json_extract(j.value, '$[1]') AND r.status = 'open'
           GROUP BY k`,
          JSON.stringify(subjects.map((k) => [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)])),
        )
      : [],
    blockable.length
      ? many<{ k: string; labels: string; scores: string | null }>(
          db,
          "SELECT subject || ':' || subject_id AS k, labels, scores FROM moderation_blocks WHERE subject IN ('post', 'comment') AND subject_id IN (SELECT value FROM json_each(?)) ORDER BY id",
          JSON.stringify(blockable.map((r) => r.subject_id)),
        )
      : [],
    subjects.length
      ? many<{ k: string; labels: string; scores: string | null; likely: number }>(
          db,
          "SELECT c.subject || ':' || c.subject_id AS k, c.labels, c.scores, c.likely FROM json_each(?) j JOIN report_checks c ON c.subject = json_extract(j.value, '$[0]') AND c.subject_id = json_extract(j.value, '$[1]')",
          JSON.stringify(subjects.map((k) => [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)])),
        )
      : [],
    authors.length
      ? many<{ account_id: string; n: number }>(
          ctx.db.get("core"),
          "SELECT account_id, COUNT(*) AS n FROM account_penalties WHERE account_id IN (SELECT value FROM json_each(?)) AND kind IN ('takedown', 'restrict', 'suspend') AND reversed_at IS NULL GROUP BY account_id",
          JSON.stringify(authors),
        )
      : [],
  ]);
  const countOf = new Map(counts.map((r) => [r.k, r.n]));
  // Ordered by id, so the latest block of a subject wins
  const aiOf = new Map<string, NonNullable<ReportView["ai"]>>([
    ...checks.map((b) => [b.k, { labels: JSON.parse(b.labels) as string[], scores: b.scores ? (JSON.parse(b.scores) as Record<string, number>) : null, likely: !!b.likely, source: "report" as const }] as const),
    ...blocks.map((b) => [b.k, { labels: JSON.parse(b.labels) as string[], scores: b.scores ? (JSON.parse(b.scores) as Record<string, number>) : null, likely: true, source: "block" as const }] as const),
  ]);
  const strikesOf = new Map(strikes.map((r) => [r.account_id, r.n]));
  const last = page[page.length - 1];
  return {
    items: page.map((r) => {
      const k = `${r.subject}:${r.subject_id}`;
      const target = targets.get(k) ?? null;
      return {
        id: r.id,
        reporterId: r.reporter_id === SYSTEM_REPORTER ? null : r.reporter_id,
        subject: r.subject,
        subjectId: r.subject_id,
        reason: r.reason,
        createdAt: r.created_at,
        target,
        openCount: countOf.get(k) ?? 1,
        ai: aiOf.get(k) ?? null,
        history: target?.author ? (strikesOf.get(target.author.id) ?? 0) : 0,
      };
    }),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}

/** Closed reports, latest closed first (only those closed since closing was recorded). Cursor = (resolved_at, id). */
export async function doneReports(ctx: Ctx, status: "all" | "actioned" | "dismissed", cursor: string | undefined, limit: number): Promise<Page<DoneReportView>> {
  const c = decodeCursor(cursor);
  const rows = await many<ReportRow & { status: "actioned" | "dismissed"; resolved_by: string | null; resolved_at: number }>(
    ctx.db.get("content"),
    `SELECT id, reporter_id, subject, subject_id, reason, created_at, status, resolved_by, resolved_at FROM reports INDEXED BY reports_resolved
      WHERE resolved_at IS NOT NULL ${status === "all" ? "" : "AND status = ?"} ${c ? "AND (resolved_at, id) < (?, ?)" : ""} ORDER BY resolved_at DESC, id DESC LIMIT ?`,
    ...(status === "all" ? [] : [status]),
    ...(c ? [Number(c[0]), c[1]] : []),
    limit + 1,
  );
  const page = rows.slice(0, limit);
  const [targets, names] = await Promise.all([loadTargets(ctx, page), accounts.usernames(ctx, page.flatMap((r) => (r.resolved_by ? [r.resolved_by] : [])))]);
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
      status: r.status,
      resolvedAt: r.resolved_at,
      resolvedBy: r.resolved_by ? { id: r.resolved_by, username: names.get(r.resolved_by) ?? null } : null,
    })),
    next: rows.length > limit && last ? encodeCursor([String(last.resolved_at), last.id]) : null,
  };
}

/** Counts for the console's badge and page headers; each is an index-only count */
export async function counts(ctx: Ctx): Promise<ModerationCounts> {
  const [reports, blocks, appeals] = await Promise.all([
    one<{ n: number }>(ctx.db.get("content"), "SELECT COUNT(*) AS n FROM reports INDEXED BY reports_open WHERE status = 'open'"),
    one<{ n: number }>(ctx.db.get("content"), "SELECT COUNT(*) AS n FROM moderation_blocks INDEXED BY moderation_blocks_status WHERE status = 'pending'"),
    one<{ n: number }>(ctx.db.get("core"), "SELECT COUNT(*) AS n FROM appeals INDEXED BY appeals_status WHERE status = 'open'"),
  ]);
  return { reports: reports?.n ?? 0, blocks: blocks?.n ?? 0, appeals: appeals?.n ?? 0 };
}

const ids = (rows: ReportRow[], subject: ReportSubject) => [...new Set(rows.filter((r) => r.subject === subject).map((r) => r.subject_id))];

/** One query per subject kind on the page, plus one for author handles. A page holds at most 100 reports. */
async function loadTargets(ctx: Ctx, rows: ReportRow[]): Promise<Map<string, ModerationTarget>> {
  const db = ctx.db.primary("content");
  const postIds = ids(rows, "post");
  const storyIds = ids(rows, "story");
  const episodeIds = ids(rows, "episode");
  const accountIds = ids(rows, "account");
  const commentIds = ids(rows, "comment");
  const soundIds = ids(rows, "sound");
  const seriesIds = ids(rows, "series");
  const [posts, stories, episodes, comments, sounds, series] = await Promise.all([
    postIds.length ? many<{ id: string; author_id: string; text: string; media: string; status: string }>(db, `SELECT id, author_id, text, media, status FROM posts WHERE id IN (${placeholders(postIds.length)})`, ...postIds) : [],
    storyIds.length ? many<{ id: string; author_id: string; media: string; removed_at: number | null }>(db, `SELECT id, author_id, media, removed_at FROM stories WHERE id IN (${placeholders(storyIds.length)})`, ...storyIds) : [],
    episodeIds.length
      ? many<{ id: string; title: string; status: string; poster_key: string | null; poster_moderation: string | null; owner_id: string }>(
          db,
          `SELECT e.id, e.title, e.status, e.poster_key, e.poster_moderation, s.owner_id FROM episodes e JOIN series s ON s.id = e.series_id WHERE e.id IN (${placeholders(episodeIds.length)})`,
          ...episodeIds,
        )
      : [],
    commentIds.length
      ? many<{ id: string; author_id: string; text: string; removed_at: number | null }>(db, `SELECT id, author_id, text, removed_at FROM episode_comments WHERE id IN (${placeholders(commentIds.length)})`, ...commentIds)
      : [],
    soundIds.length
      ? many<{ id: string; owner_id: string; title: string; media_key: string; removed_at: number | null }>(db, `SELECT id, owner_id, title, media_key, removed_at FROM sounds WHERE id IN (${placeholders(soundIds.length)})`, ...soundIds)
      : [],
    seriesIds.length
      ? many<{ id: string; owner_id: string; title: string; cover_key: string | null; status: string }>(db, `SELECT id, owner_id, title, cover_key, status FROM series WHERE id IN (${placeholders(seriesIds.length)})`, ...seriesIds)
      : [],
  ]);
  const accts = accountIds.length
    ? await many<{ id: string; username: string | null; display_name: string; avatar_key: string | null; status: string }>(
        ctx.db.primary("core"),
        `SELECT id, username, display_name, avatar_key, status FROM accounts WHERE id IN (${placeholders(accountIds.length)})`,
        ...accountIds,
      )
    : [];
  const firstMedia = new Map<string, Media | undefined>([
    ...posts.map((p) => [`post:${p.id}`, (JSON.parse(p.media) as Media[])[0]] as const),
    ...stories.map((s) => [`story:${s.id}`, JSON.parse(s.media) as Media] as const),
  ]);
  const [handles, held] = await Promise.all([
    accounts.usernames(ctx, [...posts.map((p) => p.author_id), ...stories.map((s) => s.author_id), ...episodes.map((e) => e.owner_id), ...comments.map((x) => x.author_id), ...sounds.map((x) => x.owner_id), ...series.map((x) => x.owner_id)]),
    quarantined(ctx, [...firstMedia.values()].flatMap((m) => (m ? [m.key] : []))),
  ]);
  const author = (id: string) => ({ id, username: handles.get(id) ?? null });
  const imageKey = (m: Media) => (m.kind === "image" ? m.key : (m.poster ?? null));
  // A blocked upload sits in quarantine: shown through its signed link (one per item on the page)
  const quarantineUrls = new Map(
    await Promise.all(
      [...firstMedia.values()].flatMap((m) => {
        const k = m && held.has(m.key) ? imageKey(m) : null;
        return k ? [ctx.media.quarantineUrl(k).then((u) => [m!.key, u] as const)] : [];
      }),
    ),
  );
  const preview = (m: Media | undefined) => {
    if (!m) return null;
    if (held.has(m.key)) return quarantineUrls.get(m.key) ?? null;
    const k = imageKey(m);
    return k ? ctx.media.publicUrl(k) : null;
  };

  const out = new Map<string, ModerationTarget>();
  for (const p of posts) {
    out.set(`post:${p.id}`, { kind: "post", id: p.id, author: author(p.author_id), text: p.text, mediaUrl: preview(firstMedia.get(`post:${p.id}`)), removed: p.status === "removed" });
  }
  for (const s of stories) {
    out.set(`story:${s.id}`, { kind: "story", id: s.id, author: author(s.author_id), text: "", mediaUrl: preview(firstMedia.get(`story:${s.id}`)), removed: s.removed_at !== null });
  }
  // A blocked poster is in quarantine: staff see it in the AI block list
  const posters = await Promise.all(episodes.map((e) => (e.poster_key && e.poster_moderation !== "blocked" ? ctx.media.episodePosterUrl(e.id) : null)));
  for (const [i, e] of episodes.entries()) {
    out.set(`episode:${e.id}`, { kind: "episode", id: e.id, author: author(e.owner_id), text: e.title, mediaUrl: posters[i]!, removed: e.status === "removed" });
  }
  for (const x of comments) {
    out.set(`comment:${x.id}`, { kind: "comment", id: x.id, author: author(x.author_id), text: x.text, mediaUrl: null, removed: x.removed_at !== null });
  }
  for (const x of sounds) {
    out.set(`sound:${x.id}`, { kind: "sound", id: x.id, author: author(x.owner_id), text: x.title, mediaUrl: null, audioUrl: ctx.media.publicUrl(x.media_key), removed: x.removed_at !== null });
  }
  for (const x of series) {
    out.set(`series:${x.id}`, { kind: "series", id: x.id, author: author(x.owner_id), text: x.title, mediaUrl: x.cover_key ? ctx.media.publicUrl(x.cover_key) : null, removed: x.status === "removed" });
  }
  for (const a of accts) {
    out.set(`account:${a.id}`, { kind: "account", id: a.id, author: { id: a.id, username: a.username }, text: a.display_name, mediaUrl: a.avatar_key ? ctx.media.publicUrl(a.avatar_key) : null, removed: a.status === "suspended" });
  }
  return out;
}

/** Uploads among `keys` whose objects an AI block holds in quarantine */
export async function quarantined(ctx: Ctx, keys: string[]): Promise<Set<string>> {
  const unique = [...new Set(keys)];
  if (!unique.length) return new Set();
  const rows = await many<{ subject_id: string }>(
    ctx.db.primary("content"),
    `SELECT subject_id FROM moderation_blocks INDEXED BY moderation_blocks_subject WHERE subject = 'media' AND subject_id IN (${placeholders(unique.length)}) AND objects = 'held'`,
    ...unique,
  );
  return new Set(rows.map((r) => r.subject_id));
}

/** Notification kind that tells a reporter how staff closed their report */
const OUTCOME_KIND = { actioned: "report_actioned", dismissed: "report_dismissed" } as const;

/** One notification per person whose report was closed; the AI scan's own reports have nobody to tell. */
async function notifyReporters(ctx: Ctx, closed: Array<{ id: string; reporter_id: string }>, action: "actioned" | "dismissed"): Promise<void> {
  const seen = new Set<string>();
  const jobs = closed.flatMap((r) => {
    if (r.reporter_id === SYSTEM_REPORTER || seen.has(r.reporter_id)) return [];
    seen.add(r.reporter_id);
    return [{ type: "notify" as const, accountId: r.reporter_id, kind: OUTCOME_KIND[action], actorId: "", subjectId: r.id }];
  });
  if (jobs.length) await ctx.jobs.dispatchMany(jobs);
}

export async function resolve(ctx: Ctx, reportId: string, action: "actioned" | "dismissed"): Promise<void> {
  const r = await one<{ id: string; reporter_id: string }>(ctx.db.primary("content"), "UPDATE reports SET status = ?, resolved_by = ?, resolved_at = ? WHERE id = ? AND status = 'open' RETURNING id, reporter_id", action, ctx.viewer?.id ?? null, ctx.now, reportId);
  if (!r) throw new AppError("not_found");
  await notifyReporters(ctx, [r], action);
}

/** Staff dismissed every open report on a series, its episodes and their comments at once (board AdminDrama). */
export async function dismissSeriesReports(ctx: Ctx, seriesId: string): Promise<number> {
  const closed = await many<{ id: string; reporter_id: string }>(
    ctx.db.primary("content"),
    `UPDATE reports SET status = 'dismissed', resolved_by = ?, resolved_at = ?
      WHERE status = 'open' AND (
        (subject = 'series' AND subject_id = ?)
        OR (subject = 'episode' AND subject_id IN (SELECT id FROM episodes WHERE series_id = ?))
        OR (subject = 'comment' AND subject_id IN (SELECT x.id FROM episode_comments x JOIN episodes e ON e.id = x.episode_id WHERE e.series_id = ?)))
      RETURNING id, reporter_id`,
    ctx.viewer?.id ?? null,
    ctx.now,
    seriesId,
    seriesId,
    seriesId,
  );
  await notifyReporters(ctx, closed, "dismissed");
  return closed.length;
}

export async function openReportCount(ctx: Ctx, subject: ReportSubject, subjectId: string): Promise<number> {
  const r = await one<{ n: number }>(ctx.db.get("content"), "SELECT COUNT(*) AS n FROM reports WHERE subject = ? AND subject_id = ? AND status = 'open'", subject, subjectId);
  return r?.n ?? 0;
}

const REASON_CODES = new Set<string>(REPORT_REASONS);

/** A staff takedown's reason: the one staff gave, else the most common reason of the reports it closed, else "other" */
function takedownReason(given: string | undefined, closed: Array<{ reason: string }>): string {
  if (given) return given;
  const n = new Map<string, number>();
  for (const r of closed) if (REASON_CODES.has(r.reason)) n.set(r.reason, (n.get(r.reason) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "other";
}

type ClosedReport = { id: string; reporter_id: string; reason: string };

/**
 * Staff took a group chat down (the Conversation object already refuses it) or restored it. A takedown closes its open
 * reports as actioned, tells the reporters and counts on the owner's record. The staff member is ctx.viewer.
 */
export async function groupRemoved(ctx: Ctx, groupId: string, ownerId: string | null, removed: boolean, reason?: string): Promise<void> {
  if (!removed) return;
  const closed = await many<ClosedReport>(
    ctx.db.primary("content"),
    "UPDATE reports SET status = 'actioned', resolved_by = ?, resolved_at = ? WHERE subject = 'group' AND subject_id = ? AND status = 'open' RETURNING id, reporter_id, reason",
    ctx.viewer?.id ?? null,
    ctx.now,
    groupId,
  );
  await notifyReporters(ctx, closed, "actioned");
  if (ownerId) await recordTakedown(ctx, ownerId, { reason: takedownReason(reason, closed), subject: "group", subjectId: groupId, actorId: ctx.viewer?.id ?? null });
}

/**
 * Staff takedown and restore (the staff member is ctx.viewer; an appeal's reversal restores the same way). Removal
 * hides the item everywhere it is read (every read filters on status / removed_at); restore puts it back where it was.
 * Open reports on the item are closed as actioned on removal.
 */
export async function setRemoved(ctx: Ctx, kind: ModeratedKind, id: string, removed: boolean, reason?: string): Promise<void> {
  const db = ctx.db.primary("content");
  // Restoring an item the AI blocked overturns the block, so the takedown record and the review queue follow; the
  // overturn restores the item through this function again, by then without a pending block.
  if (!removed && ctx.viewer && (kind === "post" || kind === "comment")) {
    const b = await one<{ id: string }>(
      db,
      "SELECT id FROM moderation_blocks INDEXED BY moderation_blocks_subject WHERE subject = ? AND subject_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1",
      kind,
      id,
    );
    if (b) await reviewBlock(ctx, ctx.viewer.id, b.id, "overturn");
  }
  // Removal closes the item's open reports as actioned; RETURNING names the reporters to tell (last result of a batch).
  const closeReports = stmt(db, "UPDATE reports SET status = 'actioned', resolved_by = ?, resolved_at = ? WHERE subject = ? AND subject_id = ? AND status = 'open' RETURNING id, reporter_id, reason", ctx.viewer?.id ?? null, ctx.now, kind, id);
  const closedOf = (results: D1Result[]) => (removed ? ((results[results.length - 1]?.results ?? []) as ClosedReport[]) : []);
  const closed = (results: D1Result[]) => notifyReporters(ctx, closedOf(results), "actioned");
  // A takedown counts on the owner's record (creator program eligibility) and can be appealed
  const strike = async (results: D1Result[], ownerId: string) => {
    if (removed && results[0]?.meta.changes) {
      await recordTakedown(ctx, ownerId, { reason: takedownReason(reason, closedOf(results)), subject: kind, subjectId: id, actorId: ctx.viewer?.id ?? null });
    }
  };
  if (kind === "post") {
    const p = await one<{ reply_to: string | null; author_id: string }>(db, "SELECT reply_to, author_id FROM posts WHERE id = ?", id);
    if (!p) throw new AppError("not_found");
    // Only published posts are taken down, so restore always returns to published.
    const set = removed
      ? stmt(db, "UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ? AND status = 'published'", ctx.now, id)
      : stmt(db, "UPDATE posts SET status = 'published', updated_at = ? WHERE id = ? AND status = 'removed'", ctx.now, id);
    const results = await batch(db, removed ? [set, closeReports] : [set]);
    // A reply counts toward its parent only while it is published.
    if (p.reply_to && results[0]?.meta.changes) await ctx.realtime.bumpCounter(p.reply_to, "replies", removed ? -1 : 1);
    await strike(results, p.author_id);
    await closed(results);
    await ctx.jobs.dispatch({ type: "public.refresh", subject: "post", id: id });
    // The search index and the recommendation vector drop or re-add the post based on its status
    await ctx.jobs.dispatch({ type: "search.index", postId: id });
    await ctx.jobs.dispatch({ type: "recommend.index", subject: "post", id });
    return;
  }
  if (kind === "story") {
    const s = await one<{ author_id: string }>(db, "SELECT author_id FROM stories WHERE id = ?", id);
    if (!s) throw new AppError("not_found");
    const set = stmt(db, `UPDATE stories SET removed_at = ? WHERE id = ? AND removed_at IS ${removed ? "NULL" : "NOT NULL"}`, removed ? ctx.now : null, id);
    const results = await batch(db, removed ? [set, closeReports] : [set]);
    await strike(results, s.author_id);
    await closed(results);
    return;
  }
  if (kind === "comment") {
    const x = await one<{ episode_id: string; author_id: string }>(db, "SELECT episode_id, author_id FROM episode_comments WHERE id = ?", id);
    if (!x) throw new AppError("not_found");
    const set = removed
      ? stmt(db, "UPDATE episode_comments SET removed_at = ? WHERE id = ? AND removed_at IS NULL", ctx.now, id)
      : stmt(db, "UPDATE episode_comments SET removed_at = NULL WHERE id = ? AND removed_at IS NOT NULL", id);
    const results = await batch(db, removed ? [set, closeReports] : [set]);
    // The episode's comment count only covers visible comments.
    if (results[0]?.meta.changes) await ctx.realtime.bumpCounter(episodeCounterKey(x.episode_id), "replies", removed ? -1 : 1);
    await strike(results, x.author_id);
    await closed(results);
    return;
  }
  if (kind === "sound") {
    // Stories read their sound through a join that skips removed sounds, so they go quiet at once and play it again
    // after a restore.
    const x = await one<{ owner_id: string; official: number }>(db, "SELECT owner_id, official FROM sounds WHERE id = ?", id);
    if (!x) throw new AppError("not_found");
    const set = stmt(db, `UPDATE sounds SET removed_at = ? WHERE id = ? AND removed_at IS ${removed ? "NULL" : "NOT NULL"}`, removed ? ctx.now : null, id);
    const results = await batch(db, removed ? [set, closeReports] : [set]);
    // An official sound is the platform's: taking it down records nothing against the staff member who uploaded it
    if (!x.official) await strike(results, x.owner_id);
    await closed(results);
    return;
  }
  if (kind === "series") {
    const s = await one<{ owner_id: string }>(db, "SELECT owner_id FROM series WHERE id = ?", id);
    if (!s) throw new AppError("not_found");
    // Restore returns to the status the series had before its takedown.
    const set = stmt(
      db,
      removed
        ? "UPDATE series SET removed_from = status, status = 'removed', updated_at = ? WHERE id = ? AND status <> 'removed'"
        : "UPDATE series SET status = COALESCE(removed_from, 'ongoing'), removed_from = NULL, updated_at = ? WHERE id = ? AND status = 'removed'",
      ctx.now,
      id,
    );
    const results = await batch(db, removed ? [set, closeReports] : [set]);
    await strike(results, s.owner_id);
    await closed(results);
    if (removed) await ctx.jobs.dispatch({ type: "drama.refund", seriesId: id, episodeIdx: null });
    return;
  }
  const e = await one<{ series_id: string; idx: number; owner_id: string }>(db, "SELECT e.series_id, e.idx, s.owner_id FROM episodes e JOIN series s ON s.id = e.series_id WHERE e.id = ?", id);
  if (!e) throw new AppError("not_found");
  const results = await batch(db, removed ? [removeEpisode(ctx, id), episodeCount(ctx, e.series_id), closeReports] : [restoreEpisode(ctx, id), episodeCount(ctx, e.series_id)]);
  await strike(results, e.owner_id);
  await closed(results);
  // Points spent on the episode go back to its buyers (spec: takedown refunds the original payer).
  if (removed) await ctx.jobs.dispatch({ type: "drama.refund", seriesId: e.series_id, episodeIdx: e.idx });
}

function removeEpisode(ctx: Ctx, id: string): D1PreparedStatement {
  return stmt(ctx.db.primary("content"), "UPDATE episodes SET status = 'removed' WHERE id = ? AND status <> 'removed'", id);
}

/** Restore follows the transcoder's rule: published once due, ready while scheduled, failed if never transcoded. */
function restoreEpisode(ctx: Ctx, id: string): D1PreparedStatement {
  const db = ctx.db.primary("content");
  return stmt(
    db,
    "UPDATE episodes SET status = CASE WHEN hls_key IS NULL THEN 'failed' WHEN publish_at IS NULL OR publish_at <= ? THEN 'published' ELSE 'ready' END WHERE id = ? AND status = 'removed'",
    ctx.now,
    id,
  );
}

function episodeCount(ctx: Ctx, seriesId: string): D1PreparedStatement {
  return stmt(ctx.db.primary("content"), "UPDATE series SET episodes = (SELECT COUNT(*) FROM episodes WHERE series_id = ?1 AND status = 'published'), updated_at = ?2 WHERE id = ?1", seriesId, ctx.now);
}

/**
 * Labels of a moderator verdict that cross their admin-configured threshold (moderation.thresholds). NSFW is allowed
 * and flagged by the publisher, so only the configured illegal or abusive labels ever block. A label without a score
 * counts as certain.
 */
/**
 * Blocking labels that carry the model's confidence along to logBlock (the console shows it). Copying the array
 * drops the scores, which then show as unknown.
 */
export type ScoredLabels = string[] & { scores?: Record<string, number> };

export async function blockingLabels(ctx: Ctx, verdict: { labels: string[]; scores?: Record<string, number> }): Promise<ScoredLabels> {
  const thresholds = await ctx.config.get<Record<string, number>>("moderation.thresholds", {});
  const labels: ScoredLabels = verdict.labels.filter((l) => thresholds[l] !== undefined && (verdict.scores?.[l] ?? 1) >= thresholds[l]!);
  if (verdict.scores && labels.length) labels.scores = Object.fromEntries(labels.map((l) => [l, verdict.scores![l] ?? 1]));
  return labels;
}

/**
 * Labels that block a text: the AI verdict over the thresholds plus the rule-based spam check, once each. `mod` null:
 * the rule-based check alone (a person's text that was not sampled).
 */
export async function textLabels(ctx: Ctx, mod: Moderator | null, text: string): Promise<ScoredLabels> {
  const [ai, spam] = await Promise.all([mod ? mod.check({ kind: "text", content: text }).then((v) => blockingLabels(ctx, v)) : Object.assign([] as string[], {} as { scores?: Record<string, number> }), spamLabels(ctx, text)]);
  const labels: ScoredLabels = [...new Set([...ai, ...spam])];
  if (ai.scores) labels.scores = ai.scores;
  return labels;
}

export interface BlockOptions {
  /** Live content: the block counts as a takedown on the owner's record (default true) */
  strike?: boolean;
  /** Filed for staff review as pending (default: when it strikes) */
  review?: boolean;
  /** What the block changed, for an overturn; its keys are moved to quarantine (media.hold job) */
  held?: Held;
  /** The takedown record, when the caller wrote it itself */
  penaltyId?: string;
  /** Where the held objects go: quarantine (default), or deleted at once (labels never kept for review) */
  objects?: "held" | "deleted";
}

/**
 * AI moderation block log entry, for the admin console. Blocks of live content count as a takedown on the owner's
 * record (penalties.recordTakedown) and wait for staff review (review.ts); `strike: false` for content that never went
 * live (generated drafts in the AI gate). Returns the block id.
 */
export async function logBlock(
  ctx: Ctx,
  subject: "post" | "character" | "media" | "comment" | "answer",
  subjectId: string,
  ownerId: string | null,
  labels: ScoredLabels,
  opts: BlockOptions = {},
): Promise<string> {
  const strike = opts.strike ?? true;
  const penaltyId = opts.penaltyId ?? (strike && ownerId ? await recordTakedown(ctx, ownerId, { reason: blockReason(labels), subject, subjectId, actorId: null }) : null);
  const id = newId(ctx.now);
  const objects = opts.held?.keys?.length || opts.held?.privateKeys?.length ? (opts.objects ?? "held") : null;
  await run(
    ctx.db.get("content"),
    "INSERT INTO moderation_blocks (id, subject, subject_id, owner_id, labels, scores, status, penalty_id, held, objects, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, subject, subjectId, ownerId, JSON.stringify(labels), labels.scores ? JSON.stringify(labels.scores) : null, (opts.review ?? strike) ? "pending" : null, penaltyId, opts.held ? JSON.stringify(opts.held) : null, objects, ctx.now,
  );
  if (objects) await ctx.jobs.dispatch({ type: "media.hold", blockId: id });
  return id;
}

/** The label a block's statement of reasons names: spam first (it drives the automatic rate limit), else the first */
export const blockReason = (labels: string[]) => (labels.includes("spam") ? "spam" : (labels[0] ?? "other"));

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
 * Take down a blocked upload: the Story that claimed it; or the chat message that claimed it (the caller takes the
 * media out of the message, which lives in its conversation's Durable Object); or the Character asset library; or the
 * post that claimed it; or else the uploader's (and their Characters') published posts, Stories that reused it from
 * the library, and avatars or banners that use it. Everything is hidden, not deleted, and recorded in the block's
 * `held` so staff can overturn it (review.ts); the objects go to quarantine. Labels that are never kept for review
 * (NOT_KEPT_LABELS) delete the objects and the Story at once. The uploader gets the takedown notice.
 */
export async function takeDownMedia(ctx: Ctx, key: string, labels: string[]): Promise<{ message: { conversationId: string; messageId: string } | null }> {
  const content = ctx.db.get("content");
  const m = await one<{ kind: string; owner_id: string; ref: string | null }>(content, "SELECT kind, owner_id, ref FROM media WHERE key = ?", key);
  if (!m) return { message: null };
  const keep = keptForReview(labels);
  const objects = { keys: [key], prefixes: m.kind === "video" ? [`${stories.hlsPrefix(key)}/`] : [] };
  const held: Held = { ...objects };
  const blocked = stmt(content, "UPDATE media SET moderation = 'blocked' WHERE key = ?", key);
  const story = await stories.byMedia(ctx, key);
  let message: { conversationId: string; messageId: string } | null = null;
  if (story && !keep) {
    // purge deletes the objects too
    await stories.purge(ctx, [story.id]);
    await logBlock(ctx, "media", key, m.owner_id, labels, { review: false });
    return { message: null };
  }
  if (story) {
    await batch(content, [blocked, stmt(content, "UPDATE stories SET removed_at = ? WHERE id = ? AND removed_at IS NULL", ctx.now, story.id)]);
    held.stories = [story.id];
  } else if (m.ref?.startsWith("message:")) {
    const [, conversationId = "", messageId = ""] = m.ref.split(":");
    message = { conversationId, messageId };
    held.message = message;
    await batch(content, [blocked]);
  } else if (m.ref?.startsWith("asset:")) {
    // A Character's library asset: it leaves the library; chats it was already sent to lose the object.
    await batch(content, [blocked]);
    const row = await chat.dropBlockedAsset(ctx, key);
    if (row) held.asset = row;
  } else if (m.ref?.startsWith("post:")) {
    // A post image (claimed by the post, whatever its status). A reply's parent count is corrected in D1, only when
    // this takedown unpublished it.
    const postId = m.ref.slice("post:".length);
    const p = await one<{ status: string; reply_to: string | null }>(content, "SELECT status, reply_to FROM posts WHERE id = ?", postId);
    const take = p && p.status !== "removed";
    await batch(content, [
      blocked,
      ...(take
        ? [
            stmt(content, "UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ? AND status = ?", ctx.now, postId, p.status),
            ...(p.status === "published" && p.reply_to ? [stmt(content, "UPDATE posts SET replies = MAX(replies - 1, 0) WHERE id = ? AND changes() = 1", p.reply_to)] : []),
          ]
        : []),
    ]);
    if (take) held.posts = [{ id: postId, status: p.status, replyTo: p.reply_to }];
    await ctx.jobs.dispatchMany([
      { type: "recommend.index", subject: "post", id: postId },
      { type: "public.refresh", subject: "post", id: postId },
      { type: "search.index", postId },
    ]);
  } else {
    const core = ctx.db.get("core");
    const owned = await many<{ id: string; avatar_key: string | null; banner_key: string | null }>(
      core,
      "SELECT id, avatar_key, banner_key FROM accounts WHERE id = ? UNION ALL SELECT id, avatar_key, banner_key FROM accounts WHERE owner_id = ? LIMIT 90",
      m.owner_id,
      m.owner_id,
    );
    const ids = owned.map((a) => a.id);
    // posts_author only covers published top-level posts; replies and scheduled posts are not searched here.
    const affected = `author_id IN (${placeholders(ids.length)}) AND status = 'published' AND kind <> 'reply' AND instr(media, ?) > 0`;
    const libraryPicks = `author_id IN (${placeholders(ids.length)}) AND removed_at IS NULL AND json_extract(media, '$.key') = ?`;
    // Read before the update: what is taken down is what an overturn puts back
    const [removed, picks] = await Promise.all([
      many<{ id: string }>(content, `SELECT id FROM posts WHERE ${affected}`, ...ids, JSON.stringify(key)),
      many<{ id: string }>(content, `SELECT id FROM stories WHERE ${libraryPicks}`, ...ids, key),
    ]);
    await Promise.all([
      batch(content, [
        blocked,
        stmt(content, `UPDATE posts SET status = 'removed', updated_at = ? WHERE ${affected}`, ctx.now, ...ids, JSON.stringify(key)),
        // Library picks reference the key without claiming it
        stmt(content, `UPDATE stories SET removed_at = ? WHERE ${libraryPicks}`, ctx.now, ...ids, key),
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
    held.posts = removed.map((p) => ({ id: p.id, status: "published", replyTo: null }));
    held.stories = picks.map((x) => x.id);
    held.avatars = owned.filter((a) => a.avatar_key === key).map((a) => a.id);
    held.banners = owned.filter((a) => a.banner_key === key).map((a) => a.id);
    if (removed.length) await ctx.jobs.dispatchMany(removed.flatMap((p) => [{ type: "recommend.index" as const, subject: "post" as const, id: p.id }, { type: "public.refresh" as const, subject: "post" as const, id: p.id }]));
  }
  if (!keep) await ctx.jobs.dispatch({ type: "media.delete", ...objects });
  await logBlock(ctx, "media", key, m.owner_id, labels, keep ? { held } : { review: false });
  return { message };
}

/**
 * A generated picture from the AI creation tools that the scan blocked: the jobs Worker already wrote it to quarantine.
 * It is registered as the requester's upload (blocked) and filed for review without a takedown record (it never went
 * live); an overturn adds it to the generation's results.
 */
export async function holdGenerated(ctx: Ctx, g: { generationId: string; ownerId: string; item: { key: string; width: number; height: number }; bytes: number }, labels: string[]): Promise<void> {
  await run(
    ctx.db.get("content"),
    "INSERT OR IGNORE INTO media (key, owner_id, kind, bytes, width, height, status, moderation, created_at) VALUES (?, ?, 'image', ?, ?, ?, 'ready', 'blocked', ?)",
    g.item.key, g.ownerId, g.bytes, g.item.width, g.item.height, ctx.now,
  );
  await logBlock(ctx, "media", g.item.key, g.ownerId, labels, { strike: false, review: true, held: { keys: [g.item.key], generation: { id: g.generationId, item: g.item } } });
}

/** Poster frame of a transcoded episode, in the private episodes bucket. null = nothing to scan, or already scanned. */
export async function episodeScanSource(ctx: Ctx, episodeId: string): Promise<{ imageKey: string; ownerId: string } | null> {
  const e = await one<{ poster_key: string | null; poster_moderation: string | null; owner_id: string }>(
    ctx.db.get("content"),
    "SELECT e.poster_key, e.poster_moderation, s.owner_id FROM episodes e JOIN series s ON s.id = e.series_id WHERE e.id = ?",
    episodeId,
  );
  return e?.poster_key && !e.poster_moderation ? { imageKey: e.poster_key, ownerId: e.owner_id } : null;
}

export async function markEpisodeClean(ctx: Ctx, episodeId: string): Promise<void> {
  await run(ctx.db.get("content"), "UPDATE episodes SET poster_moderation = 'ok' WHERE id = ?", episodeId);
}

/**
 * Take down an episode whose poster was blocked. Its playlists and segments stay in the private episodes bucket (no
 * token is issued for a removed episode); the poster is quarantined. The block waits for review (and is filed as a
 * report too). Buyers are refunded as for any episode takedown.
 */
export async function takeDownEpisode(ctx: Ctx, episodeId: string, labels: string[]): Promise<void> {
  const db = ctx.db.primary("content");
  const e = await one<{ series_id: string; idx: number; poster_key: string | null; owner_id: string }>(
    db,
    "SELECT e.series_id, e.idx, e.poster_key, s.owner_id FROM episodes e JOIN series s ON s.id = e.series_id WHERE e.id = ?",
    episodeId,
  );
  if (!e) return;
  await batch(db, [
    stmt(db, "UPDATE episodes SET poster_moderation = 'blocked' WHERE id = ?", episodeId),
    removeEpisode(ctx, episodeId),
    episodeCount(ctx, e.series_id),
    stmt(db, "INSERT INTO reports (id, reporter_id, subject, subject_id, reason, created_at) VALUES (?, ?, 'episode', ?, ?, ?)", newId(ctx.now), SYSTEM_REPORTER, episodeId, `ai: ${labels.join(", ")}`.slice(0, 500), ctx.now),
  ]);
  // The record names the episode, so reversing an appeal or overturning the block restores it
  const penaltyId = await recordTakedown(ctx, e.owner_id, { reason: blockReason(labels), subject: "episode", subjectId: episodeId, actorId: null });
  // The poster moves to quarantine (or is deleted, for labels never kept), so tokens already handed out stop working
  await logBlock(ctx, "media", e.poster_key ?? episodeId, e.owner_id, labels, {
    penaltyId,
    held: { episode: episodeId, ...(e.poster_key ? { privateKeys: [e.poster_key] } : {}) },
    objects: keptForReview(labels) ? "held" : "deleted",
  });
  await ctx.jobs.dispatch({ type: "drama.refund", seriesId: e.series_id, episodeIdx: e.idx });
}
export * from "./appeals.ts";
export * from "./content.ts";
export * from "./imagescan.ts";
export * from "./reportcheck.ts";
export * from "./review.ts";
export * from "./sample.ts";

export * from "./limits.ts";
export * from "./penalties.ts";
export * from "./spam.ts";
