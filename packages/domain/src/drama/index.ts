/**
 * Drama: a series belongs to one lead Character (plus supporting cast). Episodes are not generated here:
 * the external studio, authorized via OIDC (scope drama:write), delivers them through ingestEpisode.
 */
import type { Page, SeriesCard, SeriesView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, many, one, placeholders, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import * as commerce from "../commerce/index.ts";
import * as creator from "../creator/index.ts";
import type { Ctx } from "../context.ts";

export type Pricing = { mode: "free" } | { mode: "per_episode"; freeEpisodes: number; pricePerEpisode: number } | { mode: "series_only"; seriesPrice: number };

export async function upsertSeries(
  ctx: Ctx,
  actorId: string,
  input: { id?: string; title: string; synopsis: string; leadCharacterId: string; supportingCharacterIds: string[]; coverKey?: string; nsfw: boolean; pricing: Pricing },
): Promise<string> {
  if (!(await accounts.canManage(ctx, actorId, input.leadCharacterId))) throw new AppError("forbidden");
  if (input.pricing.mode !== "free") await creator.requireCreator(ctx, actorId);
  const db = ctx.db.get("content");
  const id = input.id ?? newId(ctx.now);
  const stmts = [
    stmt(
      db,
      `INSERT INTO series (id, lead_id, owner_id, title, synopsis, cover_key, nsfw, pricing, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, synopsis = excluded.synopsis, cover_key = excluded.cover_key, nsfw = excluded.nsfw, pricing = excluded.pricing, updated_at = excluded.updated_at
       WHERE series.owner_id = excluded.owner_id`,
      id,
      input.leadCharacterId,
      actorId,
      input.title,
      input.synopsis,
      input.coverKey ?? null,
      input.nsfw ? 1 : 0,
      JSON.stringify(input.pricing),
      ctx.now,
      ctx.now,
    ),
    stmt(db, "DELETE FROM series_cast WHERE series_id = ?", id),
    stmt(db, "INSERT INTO series_cast (series_id, character_id, role) VALUES (?, ?, 'lead')", id, input.leadCharacterId),
    ...input.supportingCharacterIds.filter((c) => c !== input.leadCharacterId).map((c) => stmt(db, "INSERT OR IGNORE INTO series_cast (series_id, character_id, role) VALUES (?, ?, 'supporting')", id, c)),
  ];
  await batch(db, stmts);
  return id;
}

/** External studio delivers an episode (source already in R2); transcoding is handed to the container */
export async function ingestEpisode(ctx: Ctx, clientId: string, accountId: string, input: { seriesId: string; index: number; title: string; sourceKey: string; durationMs: number; publishAt?: number }): Promise<string> {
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

export async function unlock(ctx: Ctx, accountId: string, seriesId: string, episodeIdx: number): Promise<void> {
  const s = await one<{ pricing: string; owner_id: string }>(ctx.db.get("content"), "SELECT pricing, owner_id FROM series WHERE id = ?", seriesId);
  if (!s) throw new AppError("not_found");
  const p = priceOf(JSON.parse(s.pricing) as Pricing, episodeIdx);
  if (!p.locked) return;
  const idx = p.wholeSeries ? 0 : episodeIdx;
  if (await commerce.hasUnlocked(ctx, accountId, seriesId, idx)) return;
  await commerce.transfer(ctx, {
    payerId: accountId,
    payeeId: s.owner_id,
    points: p.price,
    paidReason: "unlock_paid",
    earnedReason: "unlock_earned",
    ref: { type: "series", id: seriesId },
    idemKey: `unlock:${accountId}:${seriesId}:${idx}`,
  });
  await commerce.recordUnlock(ctx, accountId, seriesId, idx, p.price);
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

interface SeriesRow { id: string; title: string; synopsis: string; cover_key: string | null; lead_id: string; episodes: number; pricing: string; score: number; last_episode_at: number | null }

async function toCards(ctx: Ctx, rows: SeriesRow[]): Promise<SeriesCard[]> {
  const leads = await accounts.summaries(ctx, rows.map((r) => r.lead_id));
  return rows.map((r) => {
    const lead = leads.get(r.lead_id);
    return {
      id: r.id,
      title: r.title,
      synopsis: r.synopsis,
      cover: r.cover_key ? ctx.media.publicUrl(r.cover_key) : null,
      lead: { id: r.lead_id, username: lead?.username ?? "", displayName: lead?.displayName ?? "" },
      episodes: r.episodes,
      pricing: JSON.parse(r.pricing) as Pricing,
    };
  });
}

async function toViews(ctx: Ctx, rows: SeriesRow[]): Promise<SeriesView[]> {
  const viewer = ctx.viewer?.id;
  const [cards, followed] = await Promise.all([
    toCards(ctx, rows),
    viewer && rows.length
      ? many<{ series_id: string }>(ctx.db.get("content"), `SELECT series_id FROM series_follows WHERE account_id = ? AND series_id IN (${placeholders(rows.length)})`, viewer, ...rows.map((r) => r.id)).then((fs) => new Set(fs.map((f) => f.series_id)))
      : Promise.resolve(new Set<string>()),
  ]);
  return cards.map((c) => ({ ...c, following: followed.has(c.id) }));
}

/** Visible series by score. Cursor = (score, id) */
async function byScore(ctx: Ctx, cursor: string | undefined, limit: number): Promise<{ rows: SeriesRow[]; next: string | null }> {
  const c = decodeCursor(cursor);
  const rows = await many<SeriesRow>(
    ctx.db.get("content"),
    `SELECT id, title, synopsis, cover_key, lead_id, episodes, pricing, score, last_episode_at FROM series INDEXED BY series_rank
      WHERE status IN ('ongoing', 'completed') ${c ? "AND (score, id) < (?, ?)" : ""} ORDER BY score DESC, id DESC LIMIT ?`,
    ...(c ? [Number(c[0]), c[1], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { rows: page, next: rows.length > limit && last ? encodeCursor([last.score, last.id]) : null };
}

/** Shelf (theater tab), by score, with the viewer's follow state */
export async function shelf(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<SeriesView>> {
  const { rows, next } = await byScore(ctx, cursor, limit);
  return { items: await toViews(ctx, rows), next };
}

/** Explore "Drama" ranking: same order as the shelf, without viewer state so it can be cached publicly */
export async function ranking(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<SeriesCard>> {
  const { rows, next } = await byScore(ctx, cursor, limit);
  return { items: await toCards(ctx, rows), next };
}

/** Following tab: series I follow, most recently updated first */
export async function following(ctx: Ctx, accountId: string): Promise<SeriesView[]> {
  const rows = await many<SeriesRow>(
    ctx.db.get("content"),
    `SELECT s.id, s.title, s.synopsis, s.cover_key, s.lead_id, s.episodes, s.pricing, s.score, s.last_episode_at
       FROM series_follows f JOIN series s ON s.id = f.series_id
      WHERE f.account_id = ? ORDER BY s.last_episode_at DESC LIMIT 100`,
    accountId,
  );
  return toViews(ctx, rows);
}

export async function series(ctx: Ctx, id: string): Promise<(SeriesView & { episodeList: Array<{ id: string; idx: number; title: string; locked: boolean; price: number; hls: string | null; poster: string | null }> }) | null> {
  const db = ctx.db.get("content");
  const row = await one<SeriesRow>(db, "SELECT id, title, synopsis, cover_key, lead_id, episodes, pricing, score, last_episode_at FROM series WHERE id = ? AND status <> 'removed'", id);
  if (!row) return null;
  const [view] = await toViews(ctx, [row]);
  const eps = await many<{ id: string; idx: number; title: string; hls_key: string | null; poster_key: string | null }>(db, "SELECT id, idx, title, hls_key, poster_key FROM episodes WHERE series_id = ? AND status = 'published' ORDER BY idx", id);
  const pricing = JSON.parse(row.pricing) as Pricing;
  const viewer = ctx.viewer?.id;
  const whole = viewer ? await commerce.hasUnlocked(ctx, viewer, id, 0) : false;
  const episodeList = await Promise.all(
    eps.map(async (e) => {
      const p = priceOf(pricing, e.idx);
      const unlocked = !p.locked || whole || (viewer ? await commerce.hasUnlocked(ctx, viewer, id, e.idx) : false);
      return {
        id: e.id,
        idx: e.idx,
        title: e.title,
        locked: !unlocked,
        price: p.price,
        // Locked episodes never expose their stream URL.
        hls: unlocked && e.hls_key ? ctx.media.publicUrl(e.hls_key) : null,
        poster: e.poster_key ? ctx.media.publicUrl(e.poster_key) : null,
      };
    }),
  );
  return { ...view!, episodeList };
}
