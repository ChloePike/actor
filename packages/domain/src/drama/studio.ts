/**
 * Studio side of drama: creating and editing series, price bounds, and the owner's handling of episodes the partner
 * studio delivered (schedule, publish, unpublish, remove, retry a failed transcode).
 */
import type { DramaCadence, DramaGenre, DramaPriceBounds, EpisodeStatus, SeriesStatus, StudioEpisode, StudioEpisodeAction, StudioEpisodes, StudioSeriesDetail } from "@app/contracts";
import { AppError, newId } from "@app/core";
import { batch, many, one, stmt, type Db } from "@app/db";
import * as accounts from "../accounts/index.ts";
import * as commerce from "../commerce/index.ts";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as creator from "../creator/index.ts";
import { gramStatements, posterShown, priceOf, type Pricing } from "./index.ts";

/** Admin price bounds, each part merged over its default so a partial config value still works. */
export async function priceBounds(ctx: Ctx): Promise<DramaPriceBounds> {
  const d = CONFIG_DEFAULTS["drama.pricing_bounds"];
  const c = await ctx.config.get<Partial<DramaPriceBounds>>("drama.pricing_bounds", d);
  return {
    episodePrice: { ...d.episodePrice, ...c.episodePrice },
    seriesPrice: { ...d.seriesPrice, ...c.seriesPrice },
    maxFreeEpisodes: c.maxFreeEpisodes === undefined ? d.maxFreeEpisodes : c.maxFreeEpisodes,
  };
}

const within = (n: number, b: { min: number; max: number }) => n >= b.min && n <= b.max;

/**
 * Paid pricing needs the creator program, and every price must sit inside the admin bounds. Callers skip the check
 * when the pricing is unchanged, so tighter bounds or a lapsed membership never block editing other fields.
 */
export async function checkPricing(ctx: Ctx, actorId: string, pricing: Pricing): Promise<void> {
  if (pricing.mode === "free") return;
  await creator.requireCreator(ctx, actorId);
  const b = await priceBounds(ctx);
  const ok =
    pricing.mode === "per_episode"
      ? within(pricing.pricePerEpisode, b.episodePrice) &&
        (b.maxFreeEpisodes === null || pricing.freeEpisodes <= b.maxFreeEpisodes) &&
        (pricing.seriesPrice === undefined || within(pricing.seriesPrice, b.seriesPrice))
      : within(pricing.seriesPrice, b.seriesPrice);
  if (!ok) throw new AppError("price_out_of_range", undefined, b);
}

export interface SeriesInput {
  id?: string;
  title: string;
  synopsis: string;
  leadCharacterId: string;
  supportingCharacterIds: string[];
  coverKey?: string;
  nsfw: boolean;
  pricing: Pricing;
  cadence?: DramaCadence | null;
  genre?: DramaGenre | null;
  plannedEpisodes?: number | null;
  status?: "draft" | "ongoing" | "completed";
}

interface OwnRow { owner_id: string; lead_id: string; title: string; status: SeriesStatus; episodes: number; cover_key: string | null; cadence: DramaCadence | null; genre: DramaGenre | null; planned_episodes: number | null; pricing: string }

/**
 * Create a series (no id) or edit one the actor owns. The lead and the supporting cast must be Characters the actor
 * manages; the lead is fixed once the series exists, since delivered episodes were made for it. Fields left
 * undefined on an edit keep their value; null clears them. A series that viewers can already watch does not go back
 * to draft.
 */
export async function upsertSeries(ctx: Ctx, actorId: string, input: SeriesInput): Promise<string> {
  const db = ctx.db.get("content");
  const prev = input.id ? await one<OwnRow>(db, "SELECT owner_id, lead_id, title, status, episodes, cover_key, cadence, genre, planned_episodes, pricing FROM series WHERE id = ?", input.id) : null;
  if (input.id && (!prev || prev.status === "removed")) throw new AppError("not_found");
  if (prev && prev.owner_id !== actorId) throw new AppError("forbidden");
  if (prev && prev.lead_id !== input.leadCharacterId) throw new AppError("bad_request");
  const supporting = [...new Set(input.supportingCharacterIds)].filter((c) => c !== input.leadCharacterId);
  const managed = await Promise.all([input.leadCharacterId, ...supporting].map((c) => accounts.canManage(ctx, actorId, c)));
  if (managed.includes(false)) throw new AppError("forbidden");
  if (input.coverKey && !input.coverKey.startsWith(`u/${actorId}/`)) throw new AppError("forbidden");
  const pricing = JSON.stringify(input.pricing);
  if (pricing !== prev?.pricing) await checkPricing(ctx, actorId, input.pricing);
  if (prev && input.status === "draft" && prev.status !== "draft" && prev.episodes > 0) throw new AppError("series_published");

  const id = input.id ?? newId(ctx.now);
  const keep = <T>(next: T | undefined, old: T | null): T | null => (next === undefined ? old : next);
  const values = [
    input.title,
    input.synopsis,
    input.coverKey ?? prev?.cover_key ?? null,
    input.nsfw ? 1 : 0,
    pricing,
    keep(input.cadence, prev?.cadence ?? null),
    keep(input.genre, prev?.genre ?? null),
    keep(input.plannedEpisodes, prev?.planned_episodes ?? null),
    input.status ?? prev?.status ?? "ongoing",
  ];
  const write = prev
    ? stmt(
        db,
        `UPDATE series SET title = ?, synopsis = ?, cover_key = ?, nsfw = ?, pricing = ?, cadence = ?, genre = ?, planned_episodes = ?, status = ?, updated_at = ?
          WHERE id = ? AND owner_id = ? AND status <> 'removed'`,
        ...values,
        ctx.now,
        id,
        actorId,
      )
    : stmt(
        db,
        `INSERT INTO series (title, synopsis, cover_key, nsfw, pricing, cadence, genre, planned_episodes, status, id, lead_id, owner_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ...values,
        id,
        input.leadCharacterId,
        actorId,
        ctx.now,
        ctx.now,
      );
  await batch(db, [
    write,
    stmt(db, "DELETE FROM series_cast WHERE series_id = ?", id),
    stmt(db, "INSERT INTO series_cast (series_id, character_id, role) VALUES (?, ?, 'lead')", id, input.leadCharacterId),
    ...supporting.map((c) => stmt(db, "INSERT INTO series_cast (series_id, character_id, role) VALUES (?, ?, 'supporting')", id, c)),
    ...(prev?.title === input.title ? [] : gramStatements(db, id, input.title)),
  ]);
  await ctx.jobs.dispatch({ type: "recommend.index", subject: "series", id });
  return id;
}

/** A series the actor owns and has not taken down */
async function owned(ctx: Ctx, actorId: string, seriesId: string) {
  const s = await one<OwnRow & { synopsis: string; nsfw: number }>(
    ctx.db.get("content"),
    "SELECT owner_id, lead_id, title, synopsis, status, episodes, cover_key, cadence, genre, planned_episodes, nsfw, pricing FROM series WHERE id = ? AND status <> 'removed'",
    seriesId,
  );
  if (!s) throw new AppError("not_found");
  if (s.owner_id !== actorId) throw new AppError("forbidden");
  return s;
}

/** Everything the studio edit form needs */
export async function studioSeries(ctx: Ctx, actorId: string, seriesId: string): Promise<StudioSeriesDetail> {
  const s = await owned(ctx, actorId, seriesId);
  const cast = await many<{ character_id: string }>(ctx.db.get("content"), "SELECT character_id FROM series_cast WHERE series_id = ? AND role = 'supporting'", seriesId);
  const people = await accounts.summaries(ctx, [s.lead_id, ...cast.map((c) => c.character_id)]);
  const lead = people.get(s.lead_id);
  if (!lead) throw new AppError("not_found");
  return {
    id: seriesId,
    title: s.title,
    synopsis: s.synopsis,
    cover: s.cover_key ? ctx.media.publicUrl(s.cover_key) : null,
    lead,
    supporting: cast.flatMap((c) => people.get(c.character_id) ?? []),
    genre: s.genre,
    plannedEpisodes: s.planned_episodes,
    cadence: s.cadence,
    pricing: JSON.parse(s.pricing) as Pricing,
    nsfw: s.nsfw === 1,
    status: s.status,
    episodes: s.episodes,
  };
}

interface EpRow { id: string; idx: number; title: string; status: EpisodeStatus; publish_at: number | null; duration_ms: number; poster_key: string | null; poster_moderation: string | null; views: number; likes: number; comments: number; created_at: number }

/** Every delivered episode of an owned series, newest number first, with its buyers. */
export async function studioEpisodes(ctx: Ctx, actorId: string, seriesId: string): Promise<StudioEpisodes> {
  const s = await owned(ctx, actorId, seriesId);
  const pricing = JSON.parse(s.pricing) as Pricing;
  const [rows, unlocks] = await Promise.all([
    many<EpRow>(
      ctx.db.get("content"),
      "SELECT id, idx, title, status, publish_at, duration_ms, poster_key, poster_moderation, views, likes, comments, created_at FROM episodes WHERE series_id = ? ORDER BY idx DESC",
      seriesId,
    ),
    commerce.unlockCounts(ctx, seriesId),
  ]);
  return {
    items: await Promise.all(rows.map(
      async (e): Promise<StudioEpisode> => ({
        id: e.id,
        idx: e.idx,
        title: e.title,
        status: e.status,
        publishAt: e.publish_at,
        durationMs: e.duration_ms,
        poster: posterShown(e) ? await ctx.media.episodePosterUrl(e.id) : null,
        views: e.views,
        likes: e.likes,
        comments: e.comments,
        unlocks: unlocks.get(e.idx) ?? 0,
        paid: priceOf(pricing, e.idx).locked,
        createdAt: e.created_at,
      }),
    )),
    seriesUnlocks: unlocks.get(0) ?? 0,
  };
}

/** Recount the published episodes of a series, in the batch that changes one */
const recount = (db: Db, seriesId: string, now: number) =>
  stmt(db, "UPDATE series SET episodes = (SELECT COUNT(*) FROM episodes WHERE series_id = ?1 AND status = 'published'), updated_at = ?2 WHERE id = ?1", seriesId, now);

/**
 * Owner actions on a delivered episode (StudioEpisodeAction). Each update is conditional on the status it starts
 * from, so a race with the transcoder or the publish cron changes nothing and reports a conflict.
 */
export async function episodeAction(ctx: Ctx, actorId: string, episodeId: string, a: StudioEpisodeAction): Promise<void> {
  const db = ctx.db.primary("content");
  const e = await one<{ series_id: string; idx: number; status: EpisodeStatus; source_key: string }>(
    db,
    "SELECT series_id, idx, status, source_key FROM episodes WHERE id = ?",
    episodeId,
  );
  if (!e) throw new AppError("not_found");
  const s = await owned(ctx, actorId, e.series_id);
  const change = async (sql: string, ...params: unknown[]) => {
    const [r] = await batch(db, [stmt(db, sql, ...params), recount(db, e.series_id, ctx.now)]);
    if (!r?.meta.changes) throw new AppError("conflict");
  };
  switch (a.action) {
    case "rename":
      if (e.status === "removed") throw new AppError("conflict");
      return change("UPDATE episodes SET title = ? WHERE id = ? AND status <> 'removed'", a.title, episodeId);
    case "schedule":
      if (a.at <= ctx.now) throw new AppError("bad_request");
      // A processing episode keeps the time and is held at "ready" by the transcoder until then.
      return change("UPDATE episodes SET publish_at = ? WHERE id = ? AND status IN ('processing', 'ready')", a.at, episodeId);
    case "publish":
      await change("UPDATE episodes SET status = 'published', publish_at = ? WHERE id = ? AND status = 'ready'", ctx.now, episodeId);
      await ctx.jobs.dispatch({ type: "drama.published", episodeId });
      return;
    case "unpublish":
      // Buyers of this episode would lose what they paid for; removing it refunds them instead.
      if ((await commerce.openUnlocks(ctx, e.series_id, e.idx, 1)).length) throw new AppError("episode_has_unlocks");
      return change("UPDATE episodes SET status = 'ready', publish_at = NULL WHERE id = ? AND status = 'published'", episodeId);
    case "retry":
      await change("UPDATE episodes SET status = 'processing' WHERE id = ? AND status = 'failed'", episodeId);
      await ctx.jobs.dispatch({ type: "media.transcode", key: e.source_key, ownerId: s.owner_id, target: "episode", refId: episodeId });
      return;
    case "remove":
      // Never transcoded, so never watched: discard it, which frees the number for a new delivery.
      if (e.status === "processing" || e.status === "failed") return change("DELETE FROM episodes WHERE id = ? AND status IN ('processing', 'failed')", episodeId);
      await change("UPDATE episodes SET status = 'removed' WHERE id = ? AND status IN ('ready', 'published')", episodeId);
      await ctx.jobs.dispatch({ type: "drama.refund", seriesId: e.series_id, episodeIdx: e.idx });
      return;
  }
}
