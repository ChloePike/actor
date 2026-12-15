/** Theater tab rows (featured, continue watching, new releases, curated categories) and the creator's series analytics. */
import type { DramaCategory, DramaShelfSections, SeriesAnalytics, SeriesCard } from "@app/contracts";
import { AppError, episodeCounterKey } from "@app/core";
import { batch, many, one, placeholders, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import { cardsByIds, newReleases } from "./index.ts";

const ROW = 12;

/** The category name in the viewer's locale, else the first name given */
function nameOf(c: DramaCategory, locale: string): string {
  return c.names[locale] ?? c.names[locale.split("-")[0]!] ?? Object.values(c.names)[0] ?? c.key;
}

export async function sections(ctx: Ctx, locale: string, featuredIds: string[]): Promise<DramaShelfSections> {
  const viewer = ctx.viewer?.id;
  const categories = await ctx.config.get<DramaCategory[]>("drama.categories", []);
  const core = ctx.db.get("core");
  const [featured, recent, fresh, picks] = await Promise.all([
    cardsByIds(ctx, featuredIds),
    viewer && ctx.realtime.watching ? ctx.realtime.watching.recent(viewer, ROW) : Promise.resolve([]),
    newReleases(ctx, ROW),
    Promise.all(categories.map((c) => many<{ series_id: string }>(core, "SELECT series_id FROM drama_categories WHERE category = ? ORDER BY position, series_id LIMIT ?", c.key, ROW))),
  ]);
  const watchedCards = new Map((await cardsByIds(ctx, recent.map((r) => r.seriesId))).map((c) => [c.id, c]));
  const rows = await Promise.all(picks.map((p) => cardsByIds(ctx, p.map((x) => x.series_id))));
  return {
    featured,
    continueWatching: recent.flatMap((r) => {
      const series = watchedCards.get(r.seriesId);
      // Resume at the next episode unless the last one watched was the latest
      return series ? [{ series, watched: r.episode, episode: Math.min(r.episode + 1, series.episodes) }] : [];
    }),
    newReleases: fresh,
    categories: categories.map((c, i) => ({ key: c.key, name: nameOf(c, locale), items: rows[i]! })).filter((c) => c.items.length),
  };
}

/** An episode played to the end: one play on the episode, and the viewer's resume point. */
export async function recordWatch(ctx: Ctx, accountId: string, seriesId: string, episode: number): Promise<void> {
  const e = await one<{ id: string }>(ctx.db.get("content"), "SELECT id FROM episodes WHERE series_id = ? AND idx = ? AND status = 'published'", seriesId, episode);
  if (!e) return;
  await Promise.all([ctx.realtime.bumpCounter(episodeCounterKey(e.id), "views", 1), ctx.realtime.watching?.record(accountId, seriesId, episode, ctx.now)]);
}

/** Series ids per curated category, for the admin console */
export async function categoryAssignments(ctx: Ctx, category: string): Promise<SeriesCard[]> {
  const ids = await many<{ series_id: string }>(ctx.db.primary("core"), "SELECT series_id FROM drama_categories WHERE category = ? ORDER BY position, series_id LIMIT 100", category);
  return cardsByIds(ctx, ids.map((r) => r.series_id));
}

export async function seriesCategories(ctx: Ctx, seriesId: string): Promise<string[]> {
  return (await many<{ category: string }>(ctx.db.primary("core"), "SELECT category FROM drama_categories WHERE series_id = ?", seriesId)).map((r) => r.category);
}

/** Replaces a series' categories; new ones go to the end of their row. */
export async function setSeriesCategories(ctx: Ctx, seriesId: string, keys: string[]): Promise<void> {
  const known = new Set((await ctx.config.get<DramaCategory[]>("drama.categories", [])).map((c) => c.key));
  if (keys.some((k) => !known.has(k))) throw new AppError("bad_request");
  const db = ctx.db.primary("core");
  await batch(db, [
    keys.length ? stmt(db, `DELETE FROM drama_categories WHERE series_id = ? AND category NOT IN (${placeholders(keys.length)})`, seriesId, ...keys) : stmt(db, "DELETE FROM drama_categories WHERE series_id = ?", seriesId),
    ...keys.map((k) =>
      stmt(db, "INSERT OR IGNORE INTO drama_categories (category, series_id, position, created_at) SELECT ?1, ?2, COALESCE(MAX(position), 0) + 1, ?3 FROM drama_categories WHERE category = ?1", k, seriesId, ctx.now),
    ),
  ]);
}

/**
 * Series analytics for its owner and the lead's managers. Revenue is points paid (before the platform fee);
 * retention is an episode's completed plays over the first episode's.
 */
export async function analytics(ctx: Ctx, actorId: string, seriesId: string): Promise<SeriesAnalytics> {
  const content = ctx.db.get("content");
  const s = await one<{ owner_id: string; lead_id: string; views: number; followers: number }>(content, "SELECT owner_id, lead_id, views, followers FROM series WHERE id = ?", seriesId);
  if (!s) throw new AppError("not_found");
  if (s.owner_id !== actorId && !(await accounts.canManage(ctx, actorId, s.lead_id))) throw new AppError("forbidden");
  const eps = await many<{ id: string; idx: number; title: string; views: number; likes: number; comments: number }>(
    content,
    "SELECT id, idx, title, views, likes, comments FROM episodes WHERE series_id = ? AND status = 'published' ORDER BY idx LIMIT 500",
    seriesId,
  );
  const commerce = ctx.db.get("commerce");
  const [unlocks, payers, tips] = await Promise.all([
    many<{ episode_idx: number; n: number; points: number }>(commerce, "SELECT episode_idx, COUNT(*) AS n, SUM(points) AS points FROM unlocks INDEXED BY unlocks_series WHERE series_id = ? AND refunded_at IS NULL GROUP BY episode_idx", seriesId),
    one<{ n: number }>(commerce, "SELECT COUNT(DISTINCT account_id) AS n FROM unlocks INDEXED BY unlocks_series WHERE series_id = ? AND refunded_at IS NULL", seriesId),
    // Episode tips go to the series owner (drama.tip); read through the owner's tips, newest first, bounded
    eps.length
      ? one<{ points: number | null }>(
          commerce,
          `SELECT SUM(points) AS points FROM (SELECT points, subject_id FROM tips INDEXED BY tips_to WHERE to_id = ? AND subject = 'episode' ORDER BY id DESC LIMIT 10000) WHERE subject_id IN (SELECT value FROM json_each(?))`,
          s.owner_id,
          JSON.stringify(eps.map((e) => e.id)),
        )
      : Promise.resolve(null),
  ]);
  const byIdx = new Map(unlocks.map((u) => [u.episode_idx, u]));
  const first = eps[0]?.views ?? 0;
  const whole = byIdx.get(0);
  return {
    views: eps.reduce((a, e) => a + e.views, 0),
    followers: s.followers,
    revenue: { episodes: unlocks.filter((u) => u.episode_idx > 0).reduce((a, u) => a + u.points, 0), wholeSeries: whole?.points ?? 0, tips: tips?.points ?? 0 },
    unlocks: unlocks.reduce((a, u) => a + u.n, 0),
    payers: payers?.n ?? 0,
    episodes: eps.map((e) => ({
      idx: e.idx,
      title: e.title,
      views: e.views,
      likes: e.likes,
      comments: e.comments,
      unlocks: byIdx.get(e.idx)?.n ?? 0,
      points: byIdx.get(e.idx)?.points ?? 0,
      retention: first ? Math.min(1, e.views / first) : null,
    })),
  };
}
