/**
 * Drama: a series belongs to one lead Character (plus supporting cast). Episodes are not generated here:
 * the external studio, authorized via OIDC (scope drama:write), delivers them through ingestEpisode.
 */
import type { AccountSummary, ActingInView, AdminSeriesView, DramaCadence, DramaFeedItem, DramaGenre, DramaPricing, EpisodeCommentTarget, EpisodePlayback, EpisodeCommentView, EpisodeView, Page, SeriesCard, SeriesDetail, SeriesStatus, SeriesView, StudioSeries, FollowedSeriesView, EpisodeSearchHit } from "@app/contracts";
import { AppError, commentCounterKey, decodeCursor, encodeCursor, episodeCounterKey, episodeSourcePrefix, newId } from "@app/core";
import { batch, ftsQuery, many, one, placeholders, run, stmt, type Db } from "@app/db";
import * as accounts from "../accounts/index.ts";
import * as commerce from "../commerce/index.ts";
import * as creator from "../creator/index.ts";
import type { Ctx } from "../context.ts";
import * as graph from "../graph/index.ts";
import * as links from "../links/index.ts";
import * as moderation from "../moderation/index.ts";
import { checkPricing } from "./studio.ts";

export type Pricing = DramaPricing;

export * from "./studio.ts";

/**
 * External studio delivers an episode; transcoding is handed to the container. The source must be one this account
 * uploaded through /partner/uploads, i.e. a key in the private bucket (never a public media key). An episode number
 * that failed to transcode can be delivered again; any other taken number is a conflict.
 */
export async function ingestEpisode(ctx: Ctx, clientId: string, accountId: string, input: { seriesId: string; index: number; title: string; sourceKey: string; durationMs: number; publishAt?: number }): Promise<string> {
  if (!input.sourceKey.startsWith(episodeSourcePrefix(accountId))) throw new AppError("forbidden");
  const db = ctx.db.get("content");
  const s = await one<{ owner_id: string; lead_id: string; status: SeriesStatus }>(db, "SELECT owner_id, lead_id, status FROM series WHERE id = ?", input.seriesId);
  if (!s || s.status === "removed") throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, accountId, s.lead_id))) throw new AppError("forbidden");
  const id = newId(ctx.now);
  const r = await run(
    db,
    `INSERT INTO episodes (id, series_id, idx, title, source_key, duration_ms, status, publish_at, source_client, created_at) VALUES (?, ?, ?, ?, ?, ?, 'processing', ?, ?, ?)
     ON CONFLICT(series_id, idx) DO UPDATE SET id = excluded.id, title = excluded.title, source_key = excluded.source_key, duration_ms = excluded.duration_ms,
       status = 'processing', publish_at = excluded.publish_at, source_client = excluded.source_client, created_at = excluded.created_at,
       hls_key = NULL, poster_key = NULL, poster_moderation = NULL
     WHERE episodes.status = 'failed'`,
    id,
    input.seriesId,
    input.index,
    input.title,
    input.sourceKey,
    input.durationMs,
    input.publishAt ?? null,
    clientId,
    ctx.now,
  );
  if (!r.meta.changes) throw new AppError("conflict");
  await ctx.jobs.dispatch({ type: "media.transcode", key: input.sourceKey, ownerId: accountId, target: "episode", refId: id });
  return id;
}

/** Whether an episode is paid, and its price */
export function priceOf(pricing: Pricing, episodeIdx: number): { locked: boolean; price: number; wholeSeries: boolean } {
  if (pricing.mode === "free") return { locked: false, price: 0, wholeSeries: false };
  if (pricing.mode === "per_episode") return episodeIdx <= pricing.freeEpisodes ? { locked: false, price: 0, wholeSeries: false } : { locked: true, price: pricing.pricePerEpisode, wholeSeries: false };
  return { locked: true, price: pricing.seriesPrice, wholeSeries: true };
}

/**
 * "Free for tippers": a viewer who has ever tipped the series owner or its lead Character watches without unlocking.
 * There is no time window, since a tip is never refunded.
 */
async function tippersFree(ctx: Ctx, viewerId: string | undefined, rows: Array<{ pricing: Pricing; owner_id: string; lead_id: string }>): Promise<boolean[]> {
  const wants = rows.map((r) => !!viewerId && r.pricing.mode !== "free" && !!r.pricing.freeForTippers);
  if (!viewerId || !wants.some(Boolean)) return wants.map(() => false);
  const tipped = await commerce.tippedAmong(ctx, viewerId, rows.filter((_, i) => wants[i]).flatMap((r) => [r.owner_id, r.lead_id]));
  return rows.map((r, i) => wants[i]! && (tipped.has(r.owner_id) || tipped.has(r.lead_id)));
}

/** Price of the whole series in one unlock, or null when the pricing does not sell it */
export function seriesPriceOf(pricing: Pricing): number | null {
  if (pricing.mode === "series_only") return pricing.seriesPrice;
  return pricing.mode === "per_episode" ? (pricing.seriesPrice ?? null) : null;
}

/**
 * Unlocks are permanent until a takedown refunds them; only published episodes of a visible series can be bought.
 * Episode 0 buys the whole series, where the pricing sells it (series_only, or per_episode with a series price); with
 * series_only pricing any episode number does. A whole-series unlock costs the full series price even if the
 * viewer bought some episodes one by one.
 */
export async function unlock(ctx: Ctx, accountId: string, seriesId: string, episodeIdx: number): Promise<void> {
  const db = ctx.db.get("content");
  const s = await one<{ pricing: string; owner_id: string; lead_id: string }>(db, "SELECT pricing, owner_id, lead_id FROM series WHERE id = ? AND status IN ('ongoing', 'completed')", seriesId);
  if (!s) throw new AppError("not_found");
  const pricing = JSON.parse(s.pricing) as Pricing;
  if (pricing.mode === "free") return;
  const whole = episodeIdx === 0 || pricing.mode === "series_only";
  const price = whole ? seriesPriceOf(pricing) : priceOf(pricing, episodeIdx).price;
  if (price === null) throw new AppError("bad_request");
  if (!price) return;
  const [free] = await tippersFree(ctx, accountId, [{ pricing, owner_id: s.owner_id, lead_id: s.lead_id }]);
  if (free) return;
  if (!whole && !(await one(db, "SELECT 1 FROM episodes WHERE series_id = ? AND idx = ? AND status = 'published'", seriesId, episodeIdx))) throw new AppError("not_found");
  const idx = whole ? 0 : episodeIdx;
  if (await commerce.hasUnlocked(ctx, accountId, seriesId, idx)) return;
  await commerce.buyUnlock(ctx, { accountId, payeeId: s.owner_id, seriesId, episodeIdx: idx, points: price });
}

/** Creator takedown of their own series; the points of every unlock are refunded by a drama.refund job. */
export async function takeDown(ctx: Ctx, actorId: string, seriesId: string): Promise<void> {
  const db = ctx.db.primary("content");
  const s = await one<{ owner_id: string }>(db, "SELECT owner_id FROM series WHERE id = ? AND status <> 'removed'", seriesId);
  if (!s) throw new AppError("not_found");
  if (s.owner_id !== actorId) throw new AppError("forbidden");
  await run(db, "UPDATE series SET removed_from = status, status = 'removed', updated_at = ? WHERE id = ?", ctx.now, seriesId);
  await ctx.jobs.dispatch({ type: "drama.refund", seriesId, episodeIdx: null });
}

/** Studio pricing and cadence of an existing series. Only its owner may change them; paid pricing needs the creator program. */
export async function updateSettings(ctx: Ctx, actorId: string, seriesId: string, patch: { pricing?: Pricing; cadence?: DramaCadence | null }): Promise<void> {
  const db = ctx.db.get("content");
  const s = await one<{ owner_id: string; pricing: string }>(db, "SELECT owner_id, pricing FROM series WHERE id = ? AND status <> 'removed'", seriesId);
  if (!s) throw new AppError("not_found");
  if (s.owner_id !== actorId) throw new AppError("forbidden");
  if (patch.pricing && JSON.stringify(patch.pricing) !== s.pricing) await checkPricing(ctx, actorId, patch.pricing);
  // COALESCE keeps a field that is not in the patch; the cadence flag tells "clear it" (null) from "leave it".
  await run(
    db,
    "UPDATE series SET pricing = COALESCE(?, pricing), cadence = CASE WHEN ? THEN ? ELSE cadence END, updated_at = ? WHERE id = ?",
    patch.pricing ? JSON.stringify(patch.pricing) : null,
    patch.cadence !== undefined ? 1 : 0,
    patch.cadence ?? null,
    ctx.now,
    seriesId,
  );
}

interface ListRow { id: string; title: string; cover_key: string | null; lead_id: string; owner_id: string; status: SeriesStatus; episodes: number; pricing: string; cadence: DramaCadence | null; planned_episodes: number | null; created_at: number; nsfw: number }
const LIST_COLS = "id, title, cover_key, lead_id, owner_id, status, episodes, pricing, cadence, planned_episodes, created_at, nsfw";

/** Studio "My dramas": every series the account owns, newest first, taken-down ones included. Cursor = id. */
export async function mine(ctx: Ctx, ownerId: string, cursor: string | undefined, limit: number): Promise<Page<StudioSeries>> {
  const c = decodeCursor(cursor);
  const db = ctx.db.get("content");
  const rows = await many<ListRow>(
    db,
    `SELECT ${LIST_COLS} FROM series INDEXED BY series_owner WHERE owner_id = ? ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    ...(c ? [ownerId, c[0], limit + 1] : [ownerId, limit + 1]),
  );
  const page = rows.slice(0, limit);
  const ids = page.map((r) => r.id);
  const month = new Date(ctx.now);
  const [leads, counts, cast, earned] = await Promise.all([
    accounts.summaries(ctx, page.map((r) => r.lead_id)),
    ids.length
      ? many<{ series_id: string; delivered: number; next_at: number | null }>(
          db,
          `SELECT series_id, SUM(status <> 'removed') AS delivered, MIN(CASE WHEN status = 'ready' AND publish_at > ? THEN publish_at END) AS next_at
             FROM episodes WHERE series_id IN (${placeholders(ids.length)}) GROUP BY series_id`,
          ctx.now,
          ...ids,
        )
      : Promise.resolve([]),
    ids.length
      ? many<{ series_id: string; n: number }>(db, `SELECT series_id, COUNT(*) AS n FROM series_cast WHERE series_id IN (${placeholders(ids.length)}) AND role = 'supporting' GROUP BY series_id`, ...ids)
      : Promise.resolve([]),
    commerce.seriesEarnings(ctx, ownerId, ids, Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1)),
  ]);
  const bySeries = new Map(counts.map((r) => [r.series_id, r]));
  const supporting = new Map(cast.map((r) => [r.series_id, r.n]));
  const last = page[page.length - 1];
  return {
    items: page.map((r) => {
      const lead = leads.get(r.lead_id);
      const n = bySeries.get(r.id);
      return {
        id: r.id,
        title: r.title,
        cover: r.cover_key ? ctx.media.publicUrl(r.cover_key) : null,
        lead: { id: r.lead_id, username: lead?.username ?? "", displayName: lead?.displayName ?? "" },
        status: r.status,
        episodes: r.episodes,
        delivered: n?.delivered ?? 0,
        plannedEpisodes: r.planned_episodes,
        pricing: JSON.parse(r.pricing) as Pricing,
        cadence: r.cadence,
        nextEpisodeAt: n?.next_at ?? null,
        supporting: supporting.get(r.id) ?? 0,
        monthEarnings: earned.get(r.id) ?? 0,
      };
    }),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}

/**
 * Admin drama list, newest first: all, one status, or "reported" (series with open reports on themselves, their
 * episodes or episode comments, read from the open reports only). Cursor = id.
 */
export async function adminList(ctx: Ctx, status: SeriesStatus | "all" | "reported", cursor: string | undefined, limit: number, q = ""): Promise<Page<AdminSeriesView>> {
  const c = decodeCursor(cursor);
  const db = ctx.db.get("content");
  let rows: Array<ListRow & { open_reports?: number }>;
  if (q.trim()) {
    rows = await adminSearch(ctx, q.trim(), status, c?.[0], limit);
  } else if (status === "reported") {
    rows = await many<ListRow & { open_reports: number }>(
      db,
      `WITH open AS (
         SELECT e.series_id FROM reports r INDEXED BY reports_open_subject JOIN episodes e ON e.id = r.subject_id WHERE r.subject = 'episode' AND r.status = 'open'
         UNION ALL
         SELECT e.series_id FROM reports r INDEXED BY reports_open_subject JOIN episode_comments x ON x.id = r.subject_id JOIN episodes e ON e.id = x.episode_id
          WHERE r.subject = 'comment' AND r.status = 'open'
         UNION ALL
         SELECT r.subject_id FROM reports r INDEXED BY reports_open_subject WHERE r.subject = 'series' AND r.status = 'open'
       )
       SELECT ${LIST_COLS.split(", ").map((col) => `s.${col}`).join(", ")}, o.n AS open_reports
         FROM (SELECT series_id, COUNT(*) AS n FROM open GROUP BY series_id) o JOIN series s ON s.id = o.series_id
        ${c ? "WHERE s.id < ?" : ""} ORDER BY s.id DESC LIMIT ?`,
      ...(c ? [c[0]] : []),
      limit + 1,
    );
  } else {
    rows = await many<ListRow>(
      db,
      status === "all"
        ? `SELECT ${LIST_COLS} FROM series ${c ? "WHERE id < ?" : ""} ORDER BY id DESC LIMIT ?`
        : `SELECT ${LIST_COLS} FROM series INDEXED BY series_status WHERE status = ? ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
      ...(status === "all" ? [] : [status]),
      ...(c ? [c[0]] : []),
      limit + 1,
    );
  }
  const page = rows.slice(0, limit);
  const ids = page.map((r) => r.id);
  const [names, leads, revenue] = await Promise.all([
    accounts.usernames(ctx, page.map((r) => r.owner_id)),
    accounts.summaries(ctx, page.map((r) => r.lead_id)),
    ids.length
      ? many<{ series_id: string; points: number }>(
          ctx.db.get("commerce"),
          `SELECT series_id, SUM(points) AS points FROM unlocks INDEXED BY unlocks_series WHERE series_id IN (${placeholders(ids.length)}) AND refunded_at IS NULL AND created_at >= ? GROUP BY series_id`,
          ...ids,
          ctx.now - 7 * 86_400_000,
        )
      : [],
  ]);
  const earned = new Map(revenue.map((r) => [r.series_id, r.points]));
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      id: r.id,
      title: r.title,
      cover: r.cover_key ? ctx.media.publicUrl(r.cover_key) : null,
      lead: ((l) => ({ id: r.lead_id, username: l?.username || null, displayName: l?.displayName ?? "", avatar: l?.avatar ?? null, verified: l?.verified ?? null }))(leads.get(r.lead_id)),
      revenue7d: earned.get(r.id) ?? 0,
      owner: { id: r.owner_id, username: names.get(r.owner_id) ?? null },
      status: r.status,
      episodes: r.episodes,
      pricing: JSON.parse(r.pricing) as Pricing,
      createdAt: r.created_at,
      openReports: r.open_reports ?? null,
      nsfw: !!r.nsfw,
    })),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}

/**
 * Admin search: "@name" or an account id lists the series that account runs or leads; anything else matches titles of
 * every status through series_grams (the trigram index only holds visible series). Title hits are capped at
 * GRAM_HITS and come as one page, newest first; a cursor only pages the account branch. "reported" keeps series with open reports.
 */
async function adminSearch(ctx: Ctx, q: string, status: SeriesStatus | "all" | "reported", after: string | undefined, limit: number): Promise<Array<ListRow & { open_reports?: number }>> {
  const db = ctx.db.get("content");
  const account = q.startsWith("@") || /^[0-9a-z]{20,}$/i.test(q) ? await accounts.resolveRef(ctx, q) : null;
  let rows: Array<ListRow & { open_reports?: number }>;
  if (account) {
    rows = await many<ListRow>(
      db,
      `SELECT ${LIST_COLS} FROM series WHERE (owner_id = ? OR lead_id = ?) ${after ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
      account.id,
      account.id,
      ...(after ? [after] : []),
      GRAM_HITS,
    );
  } else {
    const terms = [...new Set(fold(q).split(/[\s\p{Cc}]+/u).filter(Boolean))];
    const gram = terms.flatMap((t) => (titleGrams(t).includes(t) ? [t] : titleGrams(t).slice(0, 1)))[0];
    if (!gram || after) return [];
    const hits = await many<ListRow>(
      db,
      `SELECT ${LIST_COLS} FROM series WHERE rowid IN (SELECT series_rowid FROM series_grams WHERE gram = ? LIMIT ?) ORDER BY id DESC`,
      gram,
      GRAM_HITS,
    );
    rows = hits.filter((r) => terms.every((t) => fold(r.title).includes(t)));
  }
  if (status !== "all" && status !== "reported") rows = rows.filter((r) => r.status === status);
  if (status === "reported" && rows.length) {
    const ids = rows.map((r) => r.id);
    // json_each: up to GRAM_HITS ids would pass D1's bound-parameter limit
    const open = await many<{ series_id: string; n: number }>(
      db,
      `SELECT e.series_id, COUNT(*) AS n FROM reports r INDEXED BY reports_open_subject JOIN episodes e ON e.id = r.subject_id
        WHERE r.subject = 'episode' AND r.status = 'open' AND e.series_id IN (SELECT value FROM json_each(?)) GROUP BY e.series_id
       UNION ALL
       SELECT e.series_id, COUNT(*) AS n FROM reports r INDEXED BY reports_open_subject JOIN episode_comments x ON x.id = r.subject_id JOIN episodes e ON e.id = x.episode_id
        WHERE r.subject = 'comment' AND r.status = 'open' AND e.series_id IN (SELECT value FROM json_each(?)) GROUP BY e.series_id
       UNION ALL
       SELECT r.subject_id, COUNT(*) AS n FROM reports r INDEXED BY reports_open_subject
        WHERE r.subject = 'series' AND r.status = 'open' AND r.subject_id IN (SELECT value FROM json_each(?)) GROUP BY r.subject_id`,
      JSON.stringify(ids),
      JSON.stringify(ids),
      JSON.stringify(ids),
    );
    const n = new Map<string, number>();
    for (const o of open) n.set(o.series_id, (n.get(o.series_id) ?? 0) + o.n);
    rows = rows.filter((r) => n.has(r.id)).map((r) => ({ ...r, open_reports: n.get(r.id) }));
  }
  return rows.slice(0, account ? limit + 1 : limit);
}

const REFUND_PAGE = 100;

/**
 * drama.refund job: refunds the open unlocks of a taken-down series (all of them, per-episode and whole-series) or
 * episode (its per-episode unlocks; whole-series unlocks still cover the rest of the series). Each refund marks its
 * unlock refunded in the same batch, which revokes it: if the series or episode is restored later (staff restore or an
 * appeal), refunded viewers unlock again to watch. Free episodes and "free for tippers" access involve no unlock and
 * are untouched. Each refunded viewer is told once per page. Does nothing if the takedown was reverted before the job
 * ran. Refunded unlocks drop out of openUnlocks, so a full page re-dispatches the job for the rest.
 */
export async function refundTakedown(ctx: Ctx, seriesId: string, episodeIdx: number | null): Promise<void> {
  const db = ctx.db.primary("content");
  const s = await one<{ owner_id: string; status: string }>(db, "SELECT owner_id, status FROM series WHERE id = ?", seriesId);
  if (!s) return;
  const removed =
    episodeIdx === null ? s.status === "removed" : !!(await one(db, "SELECT 1 FROM episodes WHERE series_id = ? AND idx = ? AND status = 'removed'", seriesId, episodeIdx));
  if (!removed) return;
  const page = await commerce.openUnlocks(ctx, seriesId, episodeIdx, REFUND_PAGE);
  for (const u of page) await commerce.refundUnlock(ctx, seriesId, s.owner_id, u);
  const viewers = [...new Set(page.map((u) => u.account_id))];
  if (viewers.length) await ctx.jobs.dispatchMany(viewers.map((accountId) => ({ type: "notify" as const, accountId, kind: "unlock_refunded", actorId: "", subjectId: seriesId })));
  if (page.length === REFUND_PAGE) await ctx.jobs.dispatch({ type: "drama.refund", seriesId, episodeIdx });
}

export async function follow(ctx: Ctx, accountId: string, seriesId: string, on: boolean): Promise<void> {
  const db = ctx.db.get("content");
  if (on) {
    const [r] = await batch(db, [stmt(db, "INSERT OR IGNORE INTO series_follows (account_id, series_id, created_at) VALUES (?, ?, ?)", accountId, seriesId, ctx.now)]);
    if (r?.meta.changes) await batch(db, [stmt(db, "UPDATE series SET followers = followers + 1 WHERE id = ?", seriesId), dailyFollows(ctx, seriesId, 1)]);
  } else {
    const [r] = await batch(db, [stmt(db, "DELETE FROM series_follows WHERE account_id = ? AND series_id = ?", accountId, seriesId)]);
    if (r?.meta.changes) await batch(db, [stmt(db, "UPDATE series SET followers = MAX(followers - 1, 0) WHERE id = ?", seriesId), dailyFollows(ctx, seriesId, -1)]);
  }
}

/** Net new followers of the UTC day, for the studio stats periods (content/0036) */
function dailyFollows(ctx: Ctx, seriesId: string, n: number) {
  const db = ctx.db.get("content");
  return stmt(db, "INSERT INTO series_views_daily (series_id, day, views, follows) VALUES (?, ?, 0, ?) ON CONFLICT(series_id, day) DO UPDATE SET follows = follows + excluded.follows", seriesId, Math.floor(ctx.now / 86_400_000), n);
}

interface SeriesRow {
  id: string;
  title: string;
  synopsis: string;
  cover_key: string | null;
  lead_id: string;
  owner_id: string;
  episodes: number;
  planned_episodes: number | null;
  genre: DramaGenre | null;
  status: SeriesStatus;
  views: number;
  week_views: number;
  pricing: string;
  nsfw: number;
  score: number;
  last_episode_at: number | null;
}
const SERIES_COLS = "id, title, synopsis, cover_key, lead_id, owner_id, episodes, planned_episodes, genre, status, views, week_views, pricing, nsfw, score, last_episode_at";

interface EpisodeRow { id: string; idx: number; title: string; hls_key: string | null; poster_key: string | null; poster_moderation: string | null; likes: number; comments: number }
const EPISODE_COLS = "id, idx, title, hls_key, poster_key, poster_moderation, likes, comments";

/** A poster the AI scan blocked sits in quarantine until the block is overturned; nobody gets a URL for it meanwhile. */
export function posterShown(e: { poster_key: string | null; poster_moderation: string | null }): boolean {
  return !!e.poster_key && e.poster_moderation !== "blocked";
}

async function toCards(ctx: Ctx, rows: SeriesRow[], leads?: Map<string, AccountSummary>): Promise<SeriesCard[]> {
  const leadMap = leads ?? (await accounts.summaries(ctx, rows.map((r) => r.lead_id)));
  return rows.map((r) => {
    const lead = leadMap.get(r.lead_id);
    return {
      id: r.id,
      title: r.title,
      synopsis: r.synopsis,
      cover: r.cover_key ? ctx.media.publicUrl(r.cover_key) : null,
      lead: { id: r.lead_id, username: lead?.username ?? "", displayName: lead?.displayName ?? "" },
      episodes: r.episodes,
      plannedEpisodes: r.planned_episodes,
      genre: r.genre,
      status: r.status,
      views: r.views,
      pricing: JSON.parse(r.pricing) as Pricing,
      nsfw: r.nsfw === 1,
    };
  });
}

async function toViews(ctx: Ctx, rows: SeriesRow[], leads?: Map<string, AccountSummary>): Promise<SeriesView[]> {
  const viewer = ctx.viewer?.id;
  const [cards, followed] = await Promise.all([
    toCards(ctx, rows, leads),
    viewer && rows.length
      ? many<{ series_id: string }>(ctx.db.get("content"), `SELECT series_id FROM series_follows WHERE account_id = ? AND series_id IN (${placeholders(rows.length)})`, viewer, ...rows.map((r) => r.id)).then((fs) => new Set(fs.map((f) => f.series_id)))
      : Promise.resolve(new Set<string>()),
  ]);
  return cards.map((c) => ({ ...c, following: followed.has(c.id) }));
}

/**
 * Drops series whose lead the viewer may not see (a private Character they do not follow, or one that blocked them);
 * in browsing lists (`browsing`) also those whose lead the viewer blocked or muted.
 */
async function forViewer(ctx: Ctx, rows: SeriesRow[], browsing: boolean): Promise<SeriesRow[]> {
  if (!rows.length) return rows;
  const vis = await graph.visibility(ctx, rows.map((r) => r.lead_id));
  return rows.filter((r) => !vis.hidden.has(r.lead_id) && !(browsing && vis.filtered.has(r.lead_id)));
}

/**
 * Visible series by score, all or one genre, filtered for the viewer. Cursor = (score, id) of the last row read, so
 * pages can come back short.
 */
async function byScore(ctx: Ctx, cursor: string | undefined, limit: number, genre?: DramaGenre): Promise<{ rows: SeriesRow[]; next: string | null }> {
  const c = decodeCursor(cursor);
  const rows = await many<SeriesRow>(
    ctx.db.get("content"),
    `SELECT ${SERIES_COLS} FROM series INDEXED BY ${genre ? "series_genre_rank" : "series_rank"}
      WHERE status IN ('ongoing', 'completed') ${genre ? "AND genre = ?" : ""} ${c ? "AND (score, id) < (?, ?)" : ""} ORDER BY score DESC, id DESC LIMIT ?`,
    ...(genre ? [genre] : []),
    ...(c ? [Number(c[0]), c[1]] : []),
    limit + 1,
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { rows: await forViewer(ctx, page, true), next: rows.length > limit && last ? encodeCursor([last.score, last.id]) : null };
}

/** Cards for the given series ids, in order: visible series whose lead the viewer may see (featured slots, shelf rows) */
export async function cardsByIds(ctx: Ctx, ids: string[]): Promise<SeriesCard[]> {
  if (!ids.length) return [];
  const rows = await many<SeriesRow>(ctx.db.get("content"), `SELECT ${SERIES_COLS} FROM series WHERE id IN (${placeholders(ids.length)}) AND status IN ('ongoing', 'completed') AND episodes > 0`, ...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return toCards(ctx, await forViewer(ctx, ids.map((id) => byId.get(id)).filter((r): r is SeriesRow => !!r), true));
}

/** Full views of the given visible series, in order (pinned chart entries) */
export async function viewsByIds(ctx: Ctx, ids: string[]): Promise<SeriesView[]> {
  if (!ids.length) return [];
  const rows = await many<SeriesRow>(ctx.db.get("content"), `SELECT ${SERIES_COLS} FROM series WHERE id IN (${placeholders(ids.length)}) AND status IN ('ongoing', 'completed')`, ...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return toViews(ctx, await forViewer(ctx, ids.map((id) => byId.get(id)).filter((r): r is SeriesRow => !!r), true));
}

/** Newest visible series with at least one episode, walking the id index backwards */
export async function newReleases(ctx: Ctx, limit: number): Promise<SeriesCard[]> {
  const rows = await many<SeriesRow>(
    ctx.db.get("content"),
    `SELECT ${SERIES_COLS} FROM series WHERE status IN ('ongoing', 'completed') AND episodes > 0 ORDER BY id DESC LIMIT ?`,
    limit * 2,
  );
  return toCards(ctx, (await forViewer(ctx, rows, true)).slice(0, limit));
}

/** Shelf (theater tab), by score, all or one genre, with the viewer's follow state */
export async function shelf(ctx: Ctx, cursor: string | undefined, limit: number, genre?: DramaGenre): Promise<Page<SeriesView>> {
  const { rows, next } = await byScore(ctx, cursor, limit, genre);
  return { items: await toViews(ctx, rows), next };
}

/**
 * Weekly chart: visible series by episode plays over the last 7 days (series.week_views, kept by the 10-minute cron),
 * with the viewer's follow state. Cursor = (week_views, id) of the last row read.
 */
export async function weeklyChart(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<SeriesView>> {
  const c = decodeCursor(cursor);
  const rows = await many<SeriesRow>(
    ctx.db.get("content"),
    `SELECT ${SERIES_COLS} FROM series INDEXED BY series_week
      WHERE status IN ('ongoing', 'completed') AND week_views > 0 ${c ? "AND (week_views, id) < (?, ?)" : ""} ORDER BY week_views DESC, id DESC LIMIT ?`,
    ...(c ? [Number(c[0]), c[1], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await toViews(ctx, await forViewer(ctx, page, true)), next: rows.length > limit && last ? encodeCursor([last.week_views, last.id]) : null };
}

/**
 * Profile "Drama" tab: live series the account owns or appears in (lead or cast), newest first. Gated like the
 * account's posts. Cursor = series id
 */
export async function byAccount(ctx: Ctx, accountId: string, cursor: string | undefined, limit: number): Promise<Page<SeriesView>> {
  await graph.assertCanView(ctx, accountId);
  const c = decodeCursor(cursor);
  const rows = await many<SeriesRow>(
    ctx.db.get("content"),
    `SELECT ${SERIES_COLS} FROM series
      WHERE status IN ('ongoing', 'completed') AND id IN (
        SELECT id FROM series INDEXED BY series_owner WHERE owner_id = ?1
        UNION SELECT id FROM series INDEXED BY series_lead WHERE lead_id = ?1
        UNION SELECT series_id FROM series_cast INDEXED BY series_cast_character WHERE character_id = ?1)
      ${c ? "AND id < ?2" : ""} ORDER BY id DESC LIMIT ${c ? "?3" : "?2"}`,
    ...(c ? [accountId, c[0], limit + 1] : [accountId, limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await toViews(ctx, page), next: rows.length > limit && last ? encodeCursor([last.id]) : null };
}

/** A series counts as updated on the profile's "acting in" row this long after its latest episode */
const UPDATED_MS = 7 * 86_400_000;

/**
 * Profile "acting in" row of a Character: live series it leads or is cast in, most recently updated first, with its
 * role and the total. Gated like the account's posts.
 */
export async function actingIn(ctx: Ctx, accountId: string, limit: number): Promise<ActingInView> {
  await graph.assertCanView(ctx, accountId);
  const db = ctx.db.get("content");
  // The lead is also in series_cast (role 'lead'); UNION folds the two rows into one.
  const credits = `SELECT id, 'lead' AS role FROM series INDEXED BY series_lead WHERE lead_id = ?1
    UNION SELECT series_id, CASE role WHEN 'lead' THEN 'lead' ELSE 'cast' END FROM series_cast INDEXED BY series_cast_character WHERE character_id = ?1`;
  const [rows, total] = await Promise.all([
    many<SeriesRow & { role: "lead" | "cast"; status: string }>(
      db,
      `SELECT ${SERIES_COLS.split(", ").map((c) => `s.${c}`).join(", ")}, s.status, c.role FROM (${credits}) c JOIN series s ON s.id = c.id
        WHERE s.status IN ('ongoing', 'completed') AND s.episodes > 0 ORDER BY s.last_episode_at DESC, s.id DESC LIMIT ?2`,
      accountId,
      limit,
    ),
    one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM (${credits}) c JOIN series s ON s.id = c.id WHERE s.status IN ('ongoing', 'completed') AND s.episodes > 0`, accountId),
  ]);
  const visible = await forViewer(ctx, rows, false);
  const cards = await toCards(ctx, visible);
  return {
    items: cards.map((series, i) => {
      const r = visible[i] as SeriesRow & { role: "lead" | "cast"; status: string };
      return { series, role: r.role, completed: r.status === "completed", updated: r.status === "ongoing" && !!r.last_episode_at && ctx.now - r.last_episode_at < UPDATED_MS };
    }),
    total: total?.n ?? 0,
  };
}

/** Explore "Drama" ranking: same order as the shelf, without the viewer's follow state */
export async function ranking(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<SeriesCard>> {
  const { rows, next } = await byScore(ctx, cursor, limit);
  return { items: await toCards(ctx, rows), next };
}

/** Following tab: series I follow, most recently updated first */
export async function following(ctx: Ctx, accountId: string): Promise<FollowedSeriesView[]> {
  const db = ctx.db.get("content");
  const rows = await many<SeriesRow>(
    db,
    `SELECT ${SERIES_COLS.split(", ").map((col) => `s.${col}`).join(", ")}
       FROM series_follows f JOIN series s ON s.id = f.series_id
      WHERE f.account_id = ? AND s.status IN ('ongoing', 'completed') ORDER BY s.last_episode_at DESC LIMIT 100`,
    accountId,
  );
  const shown = await forViewer(ctx, rows, false);
  const ids = shown.map((r) => r.id);
  const [views, watched, next] = await Promise.all([
    toViews(ctx, shown),
    ctx.realtime.watching ? ctx.realtime.watching.recent(accountId, 50) : Promise.resolve([]),
    ids.length
      ? many<{ series_id: string; at: number }>(
          db,
          `SELECT series_id, MIN(publish_at) AS at FROM episodes INDEXED BY episodes_scheduled
            WHERE series_id IN (SELECT value FROM json_each(?)) AND status = 'ready' AND publish_at > ? GROUP BY series_id`,
          JSON.stringify(ids),
          ctx.now,
        )
      : Promise.resolve([]),
  ]);
  const progress = new Map(watched.map((w) => [w.seriesId, w.episode]));
  const nextAt = new Map(next.map((n) => [n.series_id, n.at]));
  const last = new Map(shown.map((r) => [r.id, r.last_episode_at]));
  return views.map((v) => {
    const at = last.get(v.id);
    const n = nextAt.get(v.id);
    return { ...v, watched: progress.get(v.id) ?? null, lastEpisodeAt: at ? new Date(at).toISOString() : null, nextAt: n ? new Date(n).toISOString() : null };
  });
}

/** Paid episodes get a stream URL only once unlocked; the URL is signed and expires (see @app/core playback). */
async function episodeView(ctx: Ctx, e: EpisodeRow, price: number, unlocked: boolean, liked: boolean): Promise<EpisodeView> {
  return {
    id: e.id,
    idx: e.idx,
    title: e.title,
    locked: !unlocked,
    price,
    hls: unlocked && e.hls_key ? await ctx.media.episodePlaybackUrl(e.id) : null,
    poster: posterShown(e) ? await ctx.media.episodePosterUrl(e.id) : null,
    likes: e.likes,
    comments: e.comments,
    liked,
  };
}

async function likedByViewer(ctx: Ctx, episodeIds: string[]): Promise<Set<string>> {
  const viewer = ctx.viewer?.id;
  if (!viewer || !episodeIds.length) return new Set();
  const rows = await many<{ episode_id: string }>(
    ctx.db.get("content"),
    `SELECT episode_id FROM episode_likes WHERE account_id = ? AND episode_id IN (${placeholders(episodeIds.length)})`,
    viewer,
    ...episodeIds,
  );
  return new Set(rows.map((r) => r.episode_id));
}

/** hasUnlocked also matches a whole-series unlock (stored as episode 0). `tipperFree` comes from tippersFree. */
async function viewerUnlocked(ctx: Ctx, seriesId: string, pricing: Pricing, idx: number, tipperFree: boolean): Promise<boolean> {
  if (tipperFree || !priceOf(pricing, idx).locked) return true;
  const viewer = ctx.viewer?.id;
  return viewer ? commerce.hasUnlocked(ctx, viewer, seriesId, idx) : false;
}

/**
 * Series page. A draft is shown only to its owner, or to `draftsFor` (the partner studio account delivering to it,
 * when it may manage the lead).
 */
export async function series(ctx: Ctx, id: string, opts: { draftsFor?: string } = {}): Promise<SeriesDetail | null> {
  const db = ctx.db.get("content");
  const row = await one<SeriesRow & { cadence: DramaCadence | null; followers: number }>(db, `SELECT ${SERIES_COLS}, cadence, followers FROM series WHERE id = ? AND status <> 'removed'`, id);
  if (!row || !(await forViewer(ctx, [row], false)).length) return null;
  if (row.status === "draft" && row.owner_id !== ctx.viewer?.id && !(opts.draftsFor && (await accounts.canManage(ctx, opts.draftsFor, row.lead_id)))) return null;
  const viewer = ctx.viewer?.id;
  const pricing = JSON.parse(row.pricing) as Pricing;
  const [[view], eps, next, tippable, seriesUnlocked, castRows, watched] = await Promise.all([
    toViews(ctx, [row]),
    many<EpisodeRow>(db, `SELECT ${EPISODE_COLS} FROM episodes WHERE series_id = ? AND status = 'published' ORDER BY idx`, id),
    one<{ idx: number; publish_at: number }>(db, "SELECT idx, publish_at FROM episodes WHERE series_id = ? AND status = 'ready' AND publish_at > ? ORDER BY publish_at LIMIT 1", id, ctx.now),
    creator.approvedAmong(ctx, [row.owner_id]),
    viewer && seriesPriceOf(pricing) !== null ? commerce.hasUnlocked(ctx, viewer, id, 0) : Promise.resolve(false),
    many<{ character_id: string }>(db, "SELECT character_id FROM series_cast WHERE series_id = ? AND role = 'supporting' LIMIT 10", id),
    viewer && ctx.realtime.watching ? ctx.realtime.watching.last(viewer, id) : Promise.resolve(null),
  ]);
  // Supporting Characters the viewer may not see are left out of the cast
  const supportingIds = castRows.map((r) => r.character_id);
  const vis = supportingIds.length ? await graph.visibility(ctx, supportingIds) : null;
  const [liked, [tipperFree], people] = await Promise.all([
    likedByViewer(ctx, eps.map((e) => e.id)),
    tippersFree(ctx, ctx.viewer?.id, [{ pricing, owner_id: row.owner_id, lead_id: row.lead_id }]),
    accounts.summaries(ctx, [row.lead_id, row.owner_id, ...supportingIds.filter((x) => !vis?.hidden.has(x))]),
  ]);
  const episodeList = await Promise.all(eps.map(async (e) => episodeView(ctx, e, priceOf(pricing, e.idx).price, seriesUnlocked || (await viewerUnlocked(ctx, id, pricing, e.idx, tipperFree!)), liked.has(e.id))));
  const lead = people.get(row.lead_id);
  const cast = [
    ...(lead ? [{ account: lead, role: "lead" as const }] : []),
    ...supportingIds.flatMap((x) => {
      const a = !vis?.hidden.has(x) && people.get(x);
      return a ? [{ account: a, role: "supporting" as const }] : [];
    }),
  ];
  const latest = eps[eps.length - 1]?.idx ?? 0;
  return {
    ...view!,
    episodeList,
    cadence: row.cadence,
    followers: row.followers,
    cast,
    owner: { id: row.owner_id, username: people.get(row.owner_id)?.username ?? "" },
    // Resume at the next episode unless the last one watched was the latest
    resumeEpisode: watched === null || !latest ? null : Math.min(watched + 1, latest),
    seriesUnlocked,
    nextEpisode: next ? { idx: next.idx, at: next.publish_at } : null,
    tippable: tippable.has(row.owner_id),
    tipperFree: tipperFree!,
  };
}

/** Anonymous "For you" feed (signed-in viewers get recommend.dramaForYou): ordered like the shelf. */
export async function feed(ctx: Ctx, cursor: string | undefined, limit: number): Promise<{ items: DramaFeedItem[]; next: string | null }> {
  const c = decodeCursor(cursor);
  const rows = await many<SeriesRow>(
    ctx.db.get("content"),
    `SELECT ${SERIES_COLS} FROM series INDEXED BY series_rank
      WHERE status IN ('ongoing', 'completed') AND episodes > 0 AND nsfw = 0 ${c ? "AND (score, id) < (?, ?)" : ""} ORDER BY score DESC, id DESC LIMIT ?`,
    ...(c ? [Number(c[0]), c[1], limit + 1] : [limit + 1]),
  );
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await feedItems(ctx, await forViewer(ctx, page, true)), next: more && last ? encodeCursor([last.score, last.id]) : null };
}

/** Feed cards for series ids, in the given order; removed series, series without episodes and hidden leads are skipped. */
export async function feedByIds(ctx: Ctx, ids: string[]): Promise<DramaFeedItem[]> {
  if (!ids.length) return [];
  const rows = await many<SeriesRow>(ctx.db.get("content"), `SELECT ${SERIES_COLS} FROM series WHERE id IN (${placeholders(ids.length)}) AND status IN ('ongoing', 'completed') AND episodes > 0`, ...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return feedItems(ctx, await forViewer(ctx, ids.map((id) => byId.get(id)).filter((r): r is SeriesRow => !!r), true));
}

/** One card per series, opening on its first published episode. */
async function feedItems(ctx: Ctx, page: SeriesRow[]): Promise<DramaFeedItem[]> {
  if (!page.length) return [];
  const firsts = await many<EpisodeRow & { series_id: string }>(
    ctx.db.get("content"),
    `SELECT e.id, e.series_id, e.idx, e.title, e.hls_key, e.poster_key, e.poster_moderation, e.likes, e.comments FROM episodes e
      WHERE e.series_id IN (${placeholders(page.length)}) AND e.status = 'published'
        AND e.idx = (SELECT MIN(idx) FROM episodes WHERE series_id = e.series_id AND status = 'published')`,
    ...page.map((r) => r.id),
  );
  const firstBySeries = new Map(firsts.map((e) => [e.series_id, e]));
  const pricings = page.map((r) => JSON.parse(r.pricing) as Pricing);
  const [leads, liked, creators, tipperFree] = await Promise.all([
    accounts.summaries(ctx, page.map((r) => r.lead_id)),
    likedByViewer(ctx, firsts.map((e) => e.id)),
    creator.approvedAmong(ctx, page.map((r) => r.owner_id)),
    tippersFree(ctx, ctx.viewer?.id, page.map((r, i) => ({ pricing: pricings[i]!, owner_id: r.owner_id, lead_id: r.lead_id }))),
  ]);
  const views = await toViews(ctx, page, leads);
  const items: DramaFeedItem[] = [];
  for (const [i, row] of page.entries()) {
    const e = firstBySeries.get(row.id);
    const lead = leads.get(row.lead_id);
    if (!e || !lead) continue;
    const pricing = pricings[i]!;
    const episode = await episodeView(ctx, e, priceOf(pricing, e.idx).price, await viewerUnlocked(ctx, row.id, pricing, e.idx, tipperFree[i]!), liked.has(e.id));
    items.push({ series: views[i]!, lead, episode, tippable: creators.has(row.owner_id) });
  }
  return items;
}

/**
 * A fresh playback URL for an episode the viewer may watch now. Playback tokens live PLAYBACK_TTL_SEC and the player
 * renews them here, so access is checked again every few minutes: a refunded unlock, a takedown or an unpublish ends
 * playback without any check at the edge. Free episodes, tipper access and series buyers renew like any unlock.
 */
export async function playback(ctx: Ctx, episodeId: string): Promise<EpisodePlayback> {
  const e = await one<{ idx: number; hls_key: string | null; series_id: string; pricing: string; owner_id: string; lead_id: string }>(
    ctx.db.get("content"),
    `SELECT e.idx, e.hls_key, e.series_id, s.pricing, s.owner_id, s.lead_id FROM episodes e JOIN series s ON s.id = e.series_id
      WHERE e.id = ? AND e.status = 'published' AND s.status IN ('ongoing', 'completed')`,
    episodeId,
  );
  if (!e?.hls_key || !(await forViewer(ctx, [e as unknown as SeriesRow], false)).length) throw new AppError("not_found");
  const pricing = JSON.parse(e.pricing) as Pricing;
  const [tipperFree] = await tippersFree(ctx, ctx.viewer?.id, [{ pricing, owner_id: e.owner_id, lead_id: e.lead_id }]);
  if (!(await viewerUnlocked(ctx, e.series_id, pricing, e.idx, tipperFree!))) throw new AppError("forbidden");
  return { hls: await ctx.media.episodePlaybackUrl(episodeId) };
}

/** An episode played to the end: feeds the viewer's interests and affinity to the lead (recommend.signal). */
export async function watched(ctx: Ctx, accountId: string, seriesId: string): Promise<void> {
  await ctx.jobs.dispatch({ type: "recommend.signal", accountId, signal: "watched", subject: "series", id: seriesId });
}

/** A published episode of a visible series, with whoever receives its tips */
async function visibleEpisode(ctx: Ctx, episodeId: string): Promise<{ series_id: string; owner_id: string }> {
  const e = await one<{ series_id: string; owner_id: string }>(
    ctx.db.get("content"),
    "SELECT e.series_id, s.owner_id FROM episodes e JOIN series s ON s.id = e.series_id WHERE e.id = ? AND e.status = 'published' AND s.status IN ('ongoing', 'completed')",
    episodeId,
  );
  if (!e) throw new AppError("not_found");
  return e;
}

/** Same shape as post likes: the row is the truth, the count is merged by CounterShard. */
export async function like(ctx: Ctx, accountId: string, episodeId: string, on: boolean): Promise<void> {
  const db = ctx.db.get("content");
  if (on) await visibleEpisode(ctx, episodeId);
  const r = on
    ? await run(db, "INSERT OR IGNORE INTO episode_likes (account_id, episode_id, created_at) VALUES (?, ?, ?)", accountId, episodeId, ctx.now)
    : await run(db, "DELETE FROM episode_likes WHERE account_id = ? AND episode_id = ?", accountId, episodeId);
  if (r.meta.changes) await ctx.realtime.bumpCounter(episodeCounterKey(episodeId), "likes", on ? 1 : -1);
}

interface CommentRow { id: string; author_id: string; text: string; likes: number; created_at: number }

async function toComments(ctx: Ctx, rows: CommentRow[]): Promise<EpisodeCommentView[]> {
  const viewer = ctx.viewer?.id;
  const ids = rows.map((r) => r.id);
  const [authors, liked] = await Promise.all([
    accounts.summaries(ctx, rows.map((r) => r.author_id)),
    viewer && ids.length
      ? many<{ comment_id: string }>(ctx.db.get("content"), `SELECT comment_id FROM episode_comment_likes WHERE account_id = ? AND comment_id IN (${placeholders(ids.length)})`, viewer, ...ids)
      : Promise.resolve([]),
  ]);
  const likedSet = new Set(liked.map((r) => r.comment_id));
  const linksOf = await links.lookup(ctx, rows.map((r) => ({ text: r.text, by: r.author_id })));
  return rows.flatMap((r) => {
    const author = authors.get(r.author_id);
    return author ? [{ id: r.id, author, text: r.text, createdAt: r.created_at, mine: r.author_id === viewer, likes: r.likes, liked: likedSet.has(r.id), ...links.withLinks(linksOf(r.text)) }] : [];
  });
}

/**
 * Comments under one episode, oldest first. Comments taken down are left out, and so are authors the viewer blocked or
 * muted and authors who blocked the viewer. Cursor = comment id.
 */
export async function comments(ctx: Ctx, episodeId: string, cursor: string | undefined, limit: number): Promise<Page<EpisodeCommentView>> {
  await visibleEpisode(ctx, episodeId);
  const c = decodeCursor(cursor);
  const ex = await graph.excludedAuthors(ctx);
  const rows = await many<CommentRow>(
    ctx.db.get("content"),
    `SELECT id, author_id, text, likes, created_at FROM episode_comments INDEXED BY episode_comments_live
      WHERE episode_id = ? AND removed_at IS NULL AND author_id NOT IN (SELECT value FROM json_each(?)) ${c ? "AND id > ?" : ""} ORDER BY id LIMIT ?`,
    ...(c ? [episodeId, ex, c[0], limit + 1] : [episodeId, ex, limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await toComments(ctx, page), next: rows.length > limit && last ? encodeCursor([last.id]) : null };
}

/**
 * Visible at once, like a post; the rule-based spam check (and the AI check, when sampled) runs after the fact (applyCommentScan) and takes it down if it blocks.
 * The series owner is notified, as a post's author is of a reply.
 */
export async function comment(ctx: Ctx, accountId: string, episodeId: string, text: string): Promise<EpisodeCommentView> {
  const e = await visibleEpisode(ctx, episodeId);
  const row = { id: newId(ctx.now), author_id: accountId, text, likes: 0, created_at: ctx.now };
  await run(ctx.db.get("content"), "INSERT INTO episode_comments (id, episode_id, author_id, text, created_at) VALUES (?, ?, ?, ?, ?)", row.id, episodeId, accountId, text, ctx.now);
  await ctx.realtime.bumpCounter(episodeCounterKey(episodeId), "replies", 1);
  const jobs: Parameters<Ctx["jobs"]["dispatchMany"]>[0] = [{ type: "moderation.scan", subject: "comment", id: row.id, ai: await moderation.sampled(ctx, accountId) }];
  if (e.owner_id !== accountId) jobs.push({ type: "notify", accountId: e.owner_id, kind: "episode_comment", actorId: accountId, subjectId: row.id });
  await ctx.jobs.dispatchMany(jobs);
  const [view] = await toComments(ctx, [row]);
  return view!;
}

/** The author and the series owner can delete a comment. */
export async function deleteComment(ctx: Ctx, accountId: string, commentId: string): Promise<void> {
  const db = ctx.db.get("content");
  const c = await one<{ episode_id: string; author_id: string; owner_id: string; removed_at: number | null }>(
    db,
    "SELECT c.episode_id, c.author_id, c.removed_at, s.owner_id FROM episode_comments c JOIN episodes e ON e.id = c.episode_id JOIN series s ON s.id = e.series_id WHERE c.id = ?",
    commentId,
  );
  if (!c) throw new AppError("not_found");
  if (c.author_id !== accountId && c.owner_id !== accountId) throw new AppError("forbidden");
  // Its likes go with it (a takedown keeps them, since staff can restore the comment).
  const [r] = await batch(db, [stmt(db, "DELETE FROM episode_comments WHERE id = ?", commentId), stmt(db, "DELETE FROM episode_comment_likes WHERE comment_id = ?", commentId)]);
  // A comment already taken down was already subtracted from the count.
  if (r?.meta.changes && c.removed_at === null) await ctx.realtime.bumpCounter(episodeCounterKey(c.episode_id), "replies", -1);
}

/** A visible comment under a visible episode, whose author the viewer may see; not_found otherwise. */
async function visibleComment(ctx: Ctx, commentId: string, viewerId: string): Promise<{ author_id: string }> {
  const c = await one<{ author_id: string; episode_id: string }>(ctx.db.get("content"), "SELECT author_id, episode_id FROM episode_comments WHERE id = ? AND removed_at IS NULL", commentId);
  if (!c) throw new AppError("not_found");
  await visibleEpisode(ctx, c.episode_id);
  if ((await graph.visibility(ctx, [c.author_id], viewerId)).hidden.has(c.author_id)) throw new AppError("not_found");
  return c;
}

/** Same shape as post likes: the row is the truth, the count is merged by CounterShard. */
export async function likeComment(ctx: Ctx, accountId: string, commentId: string, on: boolean): Promise<void> {
  const db = ctx.db.get("content");
  const c = on ? await visibleComment(ctx, commentId, accountId) : null;
  const r = on
    ? await run(db, "INSERT OR IGNORE INTO episode_comment_likes (account_id, comment_id, created_at) VALUES (?, ?, ?)", accountId, commentId, ctx.now)
    : await run(db, "DELETE FROM episode_comment_likes WHERE account_id = ? AND comment_id = ?", accountId, commentId);
  if (!r.meta.changes) return;
  await ctx.realtime.bumpCounter(commentCounterKey(commentId), "likes", on ? 1 : -1);
  if (c && c.author_id !== accountId) await ctx.jobs.dispatch({ type: "notify", accountId: c.author_id, kind: "episode_comment_like", actorId: accountId, subjectId: commentId });
}

/** Series and episode number of a visible episode, so a tip notification can open it. */
export async function episodeTarget(ctx: Ctx, episodeId: string): Promise<EpisodeCommentTarget> {
  const t = await one<{ series_id: string; idx: number }>(
    ctx.db.get("content"),
    "SELECT e.series_id, e.idx FROM episodes e JOIN series s ON s.id = e.series_id WHERE e.id = ? AND e.status = 'published' AND s.status IN ('ongoing', 'completed')",
    episodeId,
  );
  if (!t) throw new AppError("not_found");
  return { seriesId: t.series_id, idx: t.idx };
}

/** Series and episode number of a visible comment, so a notification can open its episode. */
export async function commentTarget(ctx: Ctx, commentId: string): Promise<EpisodeCommentTarget> {
  const t = await one<{ series_id: string; idx: number }>(
    ctx.db.get("content"),
    `SELECT e.series_id, e.idx FROM episode_comments c JOIN episodes e ON e.id = c.episode_id JOIN series s ON s.id = e.series_id
      WHERE c.id = ? AND c.removed_at IS NULL AND e.status = 'published' AND s.status IN ('ongoing', 'completed')`,
    commentId,
  );
  if (!t) throw new AppError("not_found");
  return { seriesId: t.series_id, idx: t.idx };
}

/**
 * Apply a moderation.scan verdict (blocking labels; empty = pass) to an episode comment. A blocked comment is taken
 * down, filed as a report so staff can restore a false positive, logged, and its author is notified. Conditional on
 * the comment still being up, so a redelivered job changes nothing.
 */
export async function applyCommentScan(ctx: Ctx, commentId: string, labels: string[]): Promise<boolean> {
  if (!labels.length) return false;
  const db = ctx.db.get("content");
  const c = await one<{ author_id: string; episode_id: string }>(db, "SELECT author_id, episode_id FROM episode_comments WHERE id = ? AND removed_at IS NULL", commentId);
  if (!c) return false;
  // The jobs Worker cannot reach CounterShard, so the episode's comment count is corrected in D1 directly; the shard
  // only adds deltas on top. Each statement runs only if the previous one changed a row.
  const [r] = await batch(db, [
    stmt(db, "UPDATE episode_comments SET removed_at = ? WHERE id = ? AND removed_at IS NULL", ctx.now, commentId),
    stmt(
      db,
      "INSERT INTO reports (id, reporter_id, subject, subject_id, reason, created_at) SELECT ?, ?, 'comment', ?, ?, ? WHERE changes() = 1",
      newId(ctx.now),
      moderation.SYSTEM_REPORTER,
      commentId,
      `ai: ${labels.join(", ")}`.slice(0, 500),
      ctx.now,
    ),
    stmt(db, "UPDATE episodes SET comments = MAX(comments - 1, 0) WHERE id = ? AND changes() = 1", c.episode_id),
  ]);
  if (!r?.meta.changes) return false;
  await moderation.logBlock(ctx, "comment", commentId, c.author_id, labels);
  return true;
}

/** Tip on an episode, paid to the series owner. Only creator-program members receive tips. */
export async function tip(ctx: Ctx, fromId: string, episodeId: string, points: number, note: string | null, idemKey: string): Promise<string> {
  const e = await visibleEpisode(ctx, episodeId);
  await creator.requireCreator(ctx, e.owner_id);
  return commerce.tip(ctx, fromId, e.owner_id, points, { type: "episode", id: episodeId }, note, idemKey);
}

/** Search folding, as in the account search: NFKC, then ASCII case only. */
const fold = (s: string) => s.normalize("NFKC").replace(/[A-Z]/g, (ch) => ch.toLowerCase());
const GRAM_CHAR = /^[\p{L}\p{N}]$/u;

/**
 * series_grams entries of a title: every non-ASCII letter or digit on its own (a 1-character CJK query is a real
 * search; a single ASCII letter is not) and every pair of adjacent letters or digits.
 */
export function titleGrams(title: string): string[] {
  const cps = [...fold(title)];
  const grams = new Set<string>();
  for (const [i, ch] of cps.entries()) {
    if (!GRAM_CHAR.test(ch)) continue;
    if (ch.codePointAt(0)! > 0x7f) grams.add(ch);
    const nx = cps[i + 1];
    if (nx && GRAM_CHAR.test(nx)) grams.add(ch + nx);
  }
  return [...grams];
}

/** Statements that rewrite a series' grams; run in the batch that writes its title. */
export function gramStatements(db: Db, seriesId: string, title: string): D1PreparedStatement[] {
  return [
    stmt(db, "DELETE FROM series_grams WHERE series_rowid = (SELECT rowid FROM series WHERE id = ?)", seriesId),
    stmt(db, "INSERT OR IGNORE INTO series_grams (gram, series_rowid) SELECT g.value, s.rowid FROM json_each(?) g, series s WHERE s.id = ?", JSON.stringify(titleGrams(title)), seriesId),
  ];
}

/** Gram hits are re-ranked by score; capped so a common gram stays one bounded read. */
const GRAM_HITS = 200;

/**
 * Series search by title, best matches first (a top-N list, no pagination). A query with a term of 3+ characters
 * goes through the trigram index. A shorter one (common for CJK titles) looks up its most selective term in
 * series_grams, then keeps the visible series whose title holds every term.
 */
export async function search(ctx: Ctx, q: string, limit: number): Promise<SeriesView[]> {
  const db = ctx.db.get("content");
  const input = q.trim();
  if (!input) return [];
  const match = ftsQuery(input);
  if (!match) {
    const terms = [...new Set(fold(input).split(/[\s\p{Cc}]+/u).filter(Boolean))];
    const grams = terms.filter((t) => titleGrams(t).includes(t)).sort((a, b) => [...b].length - [...a].length);
    if (!grams.length) return [];
    const rows = await many<SeriesRow>(
      db,
      `SELECT ${SERIES_COLS} FROM series WHERE rowid IN (SELECT series_rowid FROM series_grams WHERE gram = ? LIMIT ?) AND status IN ('ongoing', 'completed')
        ORDER BY score DESC, id DESC`,
      grams[0],
      GRAM_HITS,
    );
    const hits = rows.filter((r) => terms.every((t) => fold(r.title).includes(t))).slice(0, limit);
    return toViews(ctx, await forViewer(ctx, hits, true));
  }
  const hits = await many<{ rowid: number }>(db, "SELECT rowid FROM series_fts WHERE series_fts MATCH ? ORDER BY rank LIMIT ?", match, limit);
  if (!hits.length) return [];
  const rows = await many<SeriesRow & { r: number }>(
    db,
    `SELECT rowid AS r, ${SERIES_COLS} FROM series WHERE rowid IN (${placeholders(hits.length)}) AND status IN ('ongoing', 'completed')`,
    ...hits.map((h) => h.rowid),
  );
  const byRowid = new Map(rows.map((r) => [r.r, r]));
  return toViews(ctx, await forViewer(ctx, hits.map((h) => byRowid.get(h.rowid)).filter((r): r is SeriesRow & { r: number } => !!r), true));
}

/**
 * Episode search by title (published episodes of visible series), best matches first, top N. A term of 3+ characters
 * goes through episodes_fts; a 2-character term through episode_grams, then every term must be in the title.
 */
export async function searchEpisodes(ctx: Ctx, q: string, limit: number): Promise<EpisodeSearchHit[]> {
  const db = ctx.db.get("content");
  const input = fold(q.trim());
  if (!input) return [];
  const match = ftsQuery(input);
  let rowids: number[];
  if (match) {
    rowids = (await many<{ rowid: number }>(db, "SELECT rowid FROM episodes_fts WHERE episodes_fts MATCH ? ORDER BY rank LIMIT ?", match, GRAM_HITS)).map((r) => r.rowid);
  } else {
    const terms = [...new Set(input.split(/[\s\p{Cc}]+/u).filter(Boolean))];
    const pair = terms.find((t) => [...t].length === 2);
    if (!pair) return [];
    rowids = (await many<{ episode_rowid: number }>(db, "SELECT episode_rowid FROM episode_grams WHERE gram = ? LIMIT ?", pair, GRAM_HITS)).map((r) => r.episode_rowid);
  }
  if (!rowids.length) return [];
  const eps = await many<{ r: number; id: string; idx: number; title: string; poster_key: string | null; poster_moderation: string | null; views: number; series_id: string }>(
    db,
    `SELECT rowid AS r, id, idx, title, poster_key, poster_moderation, views, series_id FROM episodes WHERE rowid IN (SELECT value FROM json_each(?)) AND status = 'published'`,
    JSON.stringify(rowids),
  );
  const terms = input.split(/[\s\p{Cc}]+/u).filter(Boolean);
  const hits = eps.filter((e) => terms.every((t) => fold(e.title).includes(t)));
  if (!hits.length) return [];
  const seriesRows = await many<SeriesRow>(db, `SELECT ${SERIES_COLS} FROM series WHERE id IN (SELECT value FROM json_each(?)) AND status IN ('ongoing', 'completed')`, JSON.stringify([...new Set(hits.map((e) => e.series_id))]));
  const shown = await forViewer(ctx, seriesRows, true);
  const cards = new Map((await toCards(ctx, shown)).map((c) => [c.id, c]));
  const order = new Map(rowids.map((r, i) => [r, i]));
  const out: EpisodeSearchHit[] = [];
  for (const e of hits.sort((a, b) => order.get(a.r)! - order.get(b.r)!)) {
    const series = cards.get(e.series_id);
    if (!series) continue;
    out.push({ id: e.id, idx: e.idx, title: e.title, poster: posterShown(e) ? await ctx.media.episodePosterUrl(e.id) : null, views: e.views, free: !priceOf(series.pricing, e.idx).locked, series });
    if (out.length === limit) break;
  }
  return out;
}

const BACKFILL_PAGE = 100;

/** drama.search_backfill job: series_grams for series written before migration content/0018, a page per run. */
export async function searchBackfill(ctx: Ctx, after = 0): Promise<void> {
  const db = ctx.db.primary("content");
  const page = await many<{ rowid: number; id: string; title: string }>(db, "SELECT rowid, id, title FROM series WHERE rowid > ? ORDER BY rowid LIMIT ?", after, BACKFILL_PAGE);
  if (page.length) await batch(db, page.flatMap((r) => gramStatements(db, r.id, r.title)));
  const last = page[page.length - 1];
  if (page.length === BACKFILL_PAGE && last) await ctx.jobs.dispatch({ type: "drama.search_backfill", after: last.rowid });
}

export * from "./shelf.ts";
