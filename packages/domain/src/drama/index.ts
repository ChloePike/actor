/**
 * Drama: a series belongs to one lead Character (plus supporting cast). Episodes are not generated here:
 * the external studio, authorized via OIDC (scope drama:write), delivers them through ingestEpisode.
 */
import type { AccountSummary, AdminSeriesView, DramaCadence, DramaFeedItem, DramaPricing, EpisodeCommentTarget, EpisodeCommentView, EpisodeView, Page, SeriesCard, SeriesDetail, SeriesStatus, SeriesView, StudioSeries } from "@app/contracts";
import { AppError, commentCounterKey, decodeCursor, encodeCursor, episodeCounterKey, episodeSourcePrefix, newId } from "@app/core";
import { batch, ftsQuery, many, one, placeholders, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import * as commerce from "../commerce/index.ts";
import * as creator from "../creator/index.ts";
import type { Ctx } from "../context.ts";
import * as graph from "../graph/index.ts";
import * as moderation from "../moderation/index.ts";

export type Pricing = DramaPricing;

export async function upsertSeries(
  ctx: Ctx,
  actorId: string,
  input: { id?: string; title: string; synopsis: string; leadCharacterId: string; supportingCharacterIds: string[]; coverKey?: string; nsfw: boolean; pricing: Pricing; cadence?: DramaCadence },
): Promise<string> {
  if (!(await accounts.canManage(ctx, actorId, input.leadCharacterId))) throw new AppError("forbidden");
  if (input.pricing.mode !== "free") await creator.requireCreator(ctx, actorId);
  const db = ctx.db.get("content");
  const id = input.id ?? newId(ctx.now);
  const stmts = [
    stmt(
      db,
      `INSERT INTO series (id, lead_id, owner_id, title, synopsis, cover_key, nsfw, pricing, cadence, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, synopsis = excluded.synopsis, cover_key = excluded.cover_key, nsfw = excluded.nsfw, pricing = excluded.pricing,
         cadence = excluded.cadence, updated_at = excluded.updated_at
       WHERE series.owner_id = excluded.owner_id`,
      id,
      input.leadCharacterId,
      actorId,
      input.title,
      input.synopsis,
      input.coverKey ?? null,
      input.nsfw ? 1 : 0,
      JSON.stringify(input.pricing),
      input.cadence ?? null,
      ctx.now,
      ctx.now,
    ),
    stmt(db, "DELETE FROM series_cast WHERE series_id = ?", id),
    stmt(db, "INSERT INTO series_cast (series_id, character_id, role) VALUES (?, ?, 'lead')", id, input.leadCharacterId),
    ...input.supportingCharacterIds.filter((c) => c !== input.leadCharacterId).map((c) => stmt(db, "INSERT OR IGNORE INTO series_cast (series_id, character_id, role) VALUES (?, ?, 'supporting')", id, c)),
  ];
  await batch(db, stmts);
  await ctx.jobs.dispatch({ type: "recommend.index", subject: "series", id });
  return id;
}

/**
 * External studio delivers an episode; transcoding is handed to the container. The source must be one this account
 * uploaded through /partner/uploads, i.e. a key in the private bucket (never a public media key).
 */
export async function ingestEpisode(ctx: Ctx, clientId: string, accountId: string, input: { seriesId: string; index: number; title: string; sourceKey: string; durationMs: number; publishAt?: number }): Promise<string> {
  if (!input.sourceKey.startsWith(episodeSourcePrefix(accountId))) throw new AppError("forbidden");
  const db = ctx.db.get("content");
  const s = await one<{ owner_id: string; lead_id: string }>(db, "SELECT owner_id, lead_id FROM series WHERE id = ?", input.seriesId);
  if (!s) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, accountId, s.lead_id))) throw new AppError("forbidden");
  const id = newId(ctx.now);
  await run(
    db,
    "INSERT INTO episodes (id, series_id, idx, title, source_key, duration_ms, status, publish_at, source_client, created_at) VALUES (?, ?, ?, ?, ?, ?, 'processing', ?, ?, ?)",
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

/** Unlocks are permanent until a takedown refunds them; only published episodes of a visible series can be bought. */
export async function unlock(ctx: Ctx, accountId: string, seriesId: string, episodeIdx: number): Promise<void> {
  const db = ctx.db.get("content");
  const s = await one<{ pricing: string; owner_id: string; lead_id: string }>(db, "SELECT pricing, owner_id, lead_id FROM series WHERE id = ? AND status IN ('ongoing', 'completed')", seriesId);
  if (!s) throw new AppError("not_found");
  const pricing = JSON.parse(s.pricing) as Pricing;
  const p = priceOf(pricing, episodeIdx);
  if (!p.locked) return;
  const [free] = await tippersFree(ctx, accountId, [{ pricing, owner_id: s.owner_id, lead_id: s.lead_id }]);
  if (free) return;
  if (!p.wholeSeries && !(await one(db, "SELECT 1 FROM episodes WHERE series_id = ? AND idx = ? AND status = 'published'", seriesId, episodeIdx))) throw new AppError("not_found");
  const idx = p.wholeSeries ? 0 : episodeIdx;
  if (await commerce.hasUnlocked(ctx, accountId, seriesId, idx)) return;
  await commerce.buyUnlock(ctx, { accountId, payeeId: s.owner_id, seriesId, episodeIdx: idx, points: p.price });
}

/** Creator takedown of their own series; the points of every unlock are refunded by a drama.refund job. */
export async function takeDown(ctx: Ctx, actorId: string, seriesId: string): Promise<void> {
  const db = ctx.db.primary("content");
  const s = await one<{ owner_id: string }>(db, "SELECT owner_id FROM series WHERE id = ? AND status <> 'removed'", seriesId);
  if (!s) throw new AppError("not_found");
  if (s.owner_id !== actorId) throw new AppError("forbidden");
  await run(db, "UPDATE series SET status = 'removed', updated_at = ? WHERE id = ?", ctx.now, seriesId);
  await ctx.jobs.dispatch({ type: "drama.refund", seriesId, episodeIdx: null });
}

/** Studio pricing and cadence of an existing series. Only its owner may change them; paid pricing needs the creator program. */
export async function updateSettings(ctx: Ctx, actorId: string, seriesId: string, patch: { pricing?: Pricing; cadence?: DramaCadence | null }): Promise<void> {
  const db = ctx.db.get("content");
  const s = await one<{ owner_id: string }>(db, "SELECT owner_id FROM series WHERE id = ? AND status <> 'removed'", seriesId);
  if (!s) throw new AppError("not_found");
  if (s.owner_id !== actorId) throw new AppError("forbidden");
  if (patch.pricing && patch.pricing.mode !== "free") await creator.requireCreator(ctx, actorId);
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

interface ListRow { id: string; title: string; cover_key: string | null; lead_id: string; owner_id: string; status: SeriesStatus; episodes: number; pricing: string; cadence: DramaCadence | null; created_at: number }
const LIST_COLS = "id, title, cover_key, lead_id, owner_id, status, episodes, pricing, cadence, created_at";

/** Studio "My dramas": every series the account owns, newest first, taken-down ones included. Cursor = id. */
export async function mine(ctx: Ctx, ownerId: string, cursor: string | undefined, limit: number): Promise<Page<StudioSeries>> {
  const c = decodeCursor(cursor);
  const rows = await many<ListRow>(
    ctx.db.get("content"),
    `SELECT ${LIST_COLS} FROM series INDEXED BY series_owner WHERE owner_id = ? ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    ...(c ? [ownerId, c[0], limit + 1] : [ownerId, limit + 1]),
  );
  const page = rows.slice(0, limit);
  const leads = await accounts.summaries(ctx, page.map((r) => r.lead_id));
  const last = page[page.length - 1];
  return {
    items: page.map((r) => {
      const lead = leads.get(r.lead_id);
      return {
        id: r.id,
        title: r.title,
        cover: r.cover_key ? ctx.media.publicUrl(r.cover_key) : null,
        lead: { id: r.lead_id, username: lead?.username ?? "", displayName: lead?.displayName ?? "" },
        status: r.status,
        episodes: r.episodes,
        pricing: JSON.parse(r.pricing) as Pricing,
        cadence: r.cadence,
      };
    }),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}

/** Admin drama list, newest first, optionally one status. Cursor = id. */
export async function adminList(ctx: Ctx, status: SeriesStatus | "all", cursor: string | undefined, limit: number): Promise<Page<AdminSeriesView>> {
  const c = decodeCursor(cursor);
  const rows = await many<ListRow>(
    ctx.db.get("content"),
    status === "all"
      ? `SELECT ${LIST_COLS} FROM series ${c ? "WHERE id < ?" : ""} ORDER BY id DESC LIMIT ?`
      : `SELECT ${LIST_COLS} FROM series INDEXED BY series_status WHERE status = ? ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    ...(status === "all" ? [] : [status]),
    ...(c ? [c[0]] : []),
    limit + 1,
  );
  const page = rows.slice(0, limit);
  const names = await accounts.usernames(ctx, page.flatMap((r) => [r.lead_id, r.owner_id]));
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      id: r.id,
      title: r.title,
      lead: { id: r.lead_id, username: names.get(r.lead_id) ?? null },
      owner: { id: r.owner_id, username: names.get(r.owner_id) ?? null },
      status: r.status,
      episodes: r.episodes,
      pricing: JSON.parse(r.pricing) as Pricing,
      createdAt: r.created_at,
    })),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}

const REFUND_PAGE = 100;

/**
 * drama.refund job: refunds the open unlocks of a taken-down series (all of them) or episode (its per-episode
 * unlocks; whole-series unlocks still cover the rest of the series). Does nothing if the takedown was reverted
 * before the job ran. Refunded unlocks drop out of openUnlocks, so a full page re-dispatches the job for the rest.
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
  if (page.length === REFUND_PAGE) await ctx.jobs.dispatch({ type: "drama.refund", seriesId, episodeIdx });
}

export async function follow(ctx: Ctx, accountId: string, seriesId: string, on: boolean): Promise<void> {
  const db = ctx.db.get("content");
  if (on) {
    const [r] = await batch(db, [stmt(db, "INSERT OR IGNORE INTO series_follows (account_id, series_id, created_at) VALUES (?, ?, ?)", accountId, seriesId, ctx.now)]);
    if (r?.meta.changes) await run(db, "UPDATE series SET followers = followers + 1 WHERE id = ?", seriesId);
  } else {
    const [r] = await batch(db, [stmt(db, "DELETE FROM series_follows WHERE account_id = ? AND series_id = ?", accountId, seriesId)]);
    if (r?.meta.changes) await run(db, "UPDATE series SET followers = MAX(followers - 1, 0) WHERE id = ?", seriesId);
  }
}

interface SeriesRow { id: string; title: string; synopsis: string; cover_key: string | null; lead_id: string; owner_id: string; episodes: number; pricing: string; nsfw: number; score: number; last_episode_at: number | null }
const SERIES_COLS = "id, title, synopsis, cover_key, lead_id, owner_id, episodes, pricing, nsfw, score, last_episode_at";

interface EpisodeRow { id: string; idx: number; title: string; hls_key: string | null; poster_key: string | null; likes: number; comments: number }
const EPISODE_COLS = "id, idx, title, hls_key, poster_key, likes, comments";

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

/** Visible series by score, filtered for the viewer. Cursor = (score, id) of the last row read, so pages can come back short. */
async function byScore(ctx: Ctx, cursor: string | undefined, limit: number): Promise<{ rows: SeriesRow[]; next: string | null }> {
  const c = decodeCursor(cursor);
  const rows = await many<SeriesRow>(
    ctx.db.get("content"),
    `SELECT ${SERIES_COLS} FROM series INDEXED BY series_rank
      WHERE status IN ('ongoing', 'completed') ${c ? "AND (score, id) < (?, ?)" : ""} ORDER BY score DESC, id DESC LIMIT ?`,
    ...(c ? [Number(c[0]), c[1], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { rows: await forViewer(ctx, page, true), next: rows.length > limit && last ? encodeCursor([last.score, last.id]) : null };
}

/** Shelf (theater tab), by score, with the viewer's follow state */
export async function shelf(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<SeriesView>> {
  const { rows, next } = await byScore(ctx, cursor, limit);
  return { items: await toViews(ctx, rows), next };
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

/** Explore "Drama" ranking: same order as the shelf, without the viewer's follow state */
export async function ranking(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<SeriesCard>> {
  const { rows, next } = await byScore(ctx, cursor, limit);
  return { items: await toCards(ctx, rows), next };
}

/** Following tab: series I follow, most recently updated first */
export async function following(ctx: Ctx, accountId: string): Promise<SeriesView[]> {
  const rows = await many<SeriesRow>(
    ctx.db.get("content"),
    `SELECT s.id, s.title, s.synopsis, s.cover_key, s.lead_id, s.owner_id, s.episodes, s.pricing, s.nsfw, s.score, s.last_episode_at
       FROM series_follows f JOIN series s ON s.id = f.series_id
      WHERE f.account_id = ? ORDER BY s.last_episode_at DESC LIMIT 100`,
    accountId,
  );
  return toViews(ctx, await forViewer(ctx, rows, false));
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
    poster: e.poster_key ? ctx.media.episodePosterUrl(e.id) : null,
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

export async function series(ctx: Ctx, id: string): Promise<SeriesDetail | null> {
  const db = ctx.db.get("content");
  const row = await one<SeriesRow & { cadence: DramaCadence | null }>(db, `SELECT ${SERIES_COLS}, cadence FROM series WHERE id = ? AND status <> 'removed'`, id);
  if (!row || !(await forViewer(ctx, [row], false)).length) return null;
  const [[view], eps, next, tippable] = await Promise.all([
    toViews(ctx, [row]),
    many<EpisodeRow>(db, `SELECT ${EPISODE_COLS} FROM episodes WHERE series_id = ? AND status = 'published' ORDER BY idx`, id),
    one<{ idx: number; publish_at: number }>(db, "SELECT idx, publish_at FROM episodes WHERE series_id = ? AND status = 'ready' AND publish_at > ? ORDER BY publish_at LIMIT 1", id, ctx.now),
    creator.approvedAmong(ctx, [row.owner_id]),
  ]);
  const pricing = JSON.parse(row.pricing) as Pricing;
  const [liked, [tipperFree]] = await Promise.all([likedByViewer(ctx, eps.map((e) => e.id)), tippersFree(ctx, ctx.viewer?.id, [{ pricing, owner_id: row.owner_id, lead_id: row.lead_id }])]);
  const episodeList = await Promise.all(eps.map(async (e) => episodeView(ctx, e, priceOf(pricing, e.idx).price, await viewerUnlocked(ctx, id, pricing, e.idx, tipperFree!), liked.has(e.id))));
  return {
    ...view!,
    episodeList,
    cadence: row.cadence,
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
    `SELECT e.id, e.series_id, e.idx, e.title, e.hls_key, e.poster_key, e.likes, e.comments FROM episodes e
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
  return rows.flatMap((r) => {
    const author = authors.get(r.author_id);
    return author ? [{ id: r.id, author, text: r.text, createdAt: r.created_at, mine: r.author_id === viewer, likes: r.likes, liked: likedSet.has(r.id) }] : [];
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
 * Visible at once, like a post; the AI check runs after the fact (applyCommentScan) and takes it down if it blocks.
 * The series owner is notified, as a post's author is of a reply.
 */
export async function comment(ctx: Ctx, accountId: string, episodeId: string, text: string): Promise<EpisodeCommentView> {
  const e = await visibleEpisode(ctx, episodeId);
  const row = { id: newId(ctx.now), author_id: accountId, text, likes: 0, created_at: ctx.now };
  await run(ctx.db.get("content"), "INSERT INTO episode_comments (id, episode_id, author_id, text, created_at) VALUES (?, ?, ?, ?, ?)", row.id, episodeId, accountId, text, ctx.now);
  await ctx.realtime.bumpCounter(episodeCounterKey(episodeId), "replies", 1);
  const jobs: Parameters<Ctx["jobs"]["dispatchMany"]>[0] = [{ type: "moderation.scan", subject: "comment", id: row.id }];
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
  await ctx.jobs.dispatch({ type: "notify", accountId: c.author_id, kind: "comment_flagged", actorId: "", subjectId: commentId });
  return true;
}

/** Tip on an episode, paid to the series owner. Only creator-program members receive tips. */
export async function tip(ctx: Ctx, fromId: string, episodeId: string, points: number, note: string | null, idemKey: string): Promise<string> {
  const e = await visibleEpisode(ctx, episodeId);
  await creator.requireCreator(ctx, e.owner_id);
  return commerce.tip(ctx, fromId, e.owner_id, points, { type: "episode", id: episodeId }, note, idemKey);
}

/**
 * Series search by title, best matches first (a top-N list, no pagination). The trigram index needs 3+ characters
 * per term; a shorter query (common for CJK titles) walks the visible series in rank order and stops at `limit`
 * matches, which reads at most every visible series.
 */
export async function search(ctx: Ctx, q: string, limit: number): Promise<SeriesView[]> {
  const db = ctx.db.get("content");
  const input = q.trim();
  if (!input) return [];
  const match = ftsQuery(input);
  if (!match) {
    const rows = await many<SeriesRow>(
      db,
      `SELECT ${SERIES_COLS} FROM series INDEXED BY series_rank WHERE status IN ('ongoing', 'completed') AND instr(title, ?) > 0 ORDER BY score DESC, id DESC LIMIT ?`,
      input,
      limit,
    );
    return toViews(ctx, await forViewer(ctx, rows, true));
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
