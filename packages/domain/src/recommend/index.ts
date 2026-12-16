/**
 * "For you" feeds (home posts and drama series), in two stages. Candidates come from four sources: Vectorize
 * neighbours of the viewer's interest vector, recent items from authors the viewer has affinity with (and the follow
 * timeline), trending, and a few random fresh items. A hand-tuned score ranks them (rank.ts) and the list is cached
 * in the viewer's UserHub for a few minutes, so pages and refreshes inside that window cost one Durable Object call.
 * Boosted posts never compete in the ranking: they fill labeled promoted slots. See README.md for the setup.
 */
import { effectiveTier, type DramaFeedItem, type NsfwDisplay, type Page, type PostView, type TierEntitlements } from "@app/contracts";
import { AppError, boostCounterKey, decodeCursor, encodeCursor, idFloor, newId, type Job, type VectorFilter } from "@app/core";
import { many, one, placeholders } from "@app/db";
import * as accounts from "../accounts/index.ts";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as creator from "../creator/index.ts";
import * as drama from "../drama/index.ts";
import * as featured from "../featured/index.ts";
import * as graph from "../graph/index.ts";
import * as posts from "../posts/index.ts";
import * as topics from "../topics/index.ts";
import { rank, withPromoted, type Candidate, type Weights } from "./rank.ts";
import type { Feed, ListItem, Profile, ReadRequest, Source } from "./state.ts";
import { embeddingText, languageOf, localeLanguage } from "./text.ts";

export { decay, RecommendState, type Feed, type ListItem, type Profile, type ReadRequest, type ReadResult, type RecommendStore, type SignalInput, type SqlExec } from "./state.ts";
export { languageOf } from "./text.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** D1 allows 100 bound parameters per statement */
const CHUNK = 90;
/** Fresh items read for the exploration picks */
const FRESH_POOL = 50;
const PROMOTED_POOL = 20;
/** Recent posts read from the creator recommendation pool */
const CREATOR_POOL = 50;
/** Recent posts read from the topics the viewer follows */
const TOPIC_POOL = 100;

type Signal = Extract<Job, { type: "recommend.signal" }>["signal"];

export interface Settings {
  weights: Weights;
  signals: Record<Signal, number>;
  authorPenalty: number;
  maxPerAuthor: number;
  listSize: number;
  cacheMs: number;
  seenMs: number;
  vectorTopK: number;
  affinityAuthors: number;
  trendingK: number;
  exploreCount: number;
  maxAgeMs: number;
  freshnessMs: number;
  interestHalfLifeMs: number;
  affinityHalfLifeMs: number;
  engagementPrior: number;
  promotedEvery: number;
  avoidSimilarity: number;
  creatorAuthors: number;
}

export async function settings(ctx: Ctx): Promise<Settings> {
  const get = <K extends keyof typeof CONFIG_DEFAULTS>(k: K) => ctx.config.get(k, CONFIG_DEFAULTS[k]) as Promise<(typeof CONFIG_DEFAULTS)[K]>;
  const [weights, signals, authorPenalty, maxPerAuthor, listSize, cacheMin, seenH, topK, affN, trendK, explore, maxAgeD, freshH, interestD, affinityD, prior, promotedEvery, avoidSimilarity, creatorAuthors] = await Promise.all([
    get("recommend.weights"),
    get("recommend.signals"),
    get("recommend.author_penalty"),
    get("recommend.max_per_author"),
    get("recommend.list_size"),
    get("recommend.cache_minutes"),
    get("recommend.seen_hours"),
    get("recommend.vector_top_k"),
    get("recommend.affinity_authors"),
    get("recommend.trending_candidates"),
    get("recommend.explore_count"),
    get("recommend.max_age_days"),
    get("recommend.freshness_half_life_hours"),
    get("recommend.interest_half_life_days"),
    get("recommend.affinity_half_life_days"),
    get("recommend.engagement_prior"),
    get("recommend.promoted_every"),
    get("recommend.avoid_similarity"),
    get("recommend.creator_authors"),
  ]);
  return {
    // Stored values may leave keys out; the defaults fill them in.
    weights: { ...CONFIG_DEFAULTS["recommend.weights"], ...weights },
    signals: { ...CONFIG_DEFAULTS["recommend.signals"], ...signals },
    authorPenalty,
    maxPerAuthor,
    listSize,
    cacheMs: cacheMin * 60_000,
    seenMs: seenH * HOUR,
    vectorTopK: Math.min(100, topK),
    affinityAuthors: Math.min(CHUNK, affN),
    trendingK: trendK,
    exploreCount: explore,
    maxAgeMs: maxAgeD * DAY,
    freshnessMs: freshH * HOUR,
    interestHalfLifeMs: interestD * DAY,
    affinityHalfLifeMs: affinityD * DAY,
    engagementPrior: prior,
    promotedEvery,
    avoidSimilarity,
    creatorAuthors: Math.min(CHUNK, creatorAuthors),
  };
}

// ---------- Feeds (request path) ----------

/** Home "For you". Anonymous viewers, and Workers without a UserHub, get plain trending. */
export async function forYou(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const store = ctx.recommend?.store;
  const page = !ctx.viewer || !store ? await posts.trending(ctx, cursor, limit) : await served(ctx, ctx.viewer.id, cursor, limit);
  return cursor ? page : withFeatured(ctx, page);
}

async function served(ctx: Ctx, viewerId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const { items, next } = await serve(ctx, viewerId, "post", cursor, limit);
  return { items: await posts.hydrate(ctx, items.map((i) => i.id)), next };
}

/** Staff-featured posts (featured slots, placement home) lead the first page; hydrate drops what the viewer may not see */
async function withFeatured(ctx: Ctx, page: Page<PostView>): Promise<Page<PostView>> {
  const ids = (await featured.liveIds(ctx, "home")).filter((i) => i.subject === "post").map((i) => i.id);
  if (!ids.length) return page;
  const top = await posts.hydrate(ctx, ids);
  const seen = new Set(top.map((p) => p.id));
  return { items: [...top, ...page.items.filter((p) => !seen.has(p.id))], next: page.next };
}

/** Shorts "For you". Anonymous viewers get the Shorts by trending score. */
export async function shortsForYou(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const store = ctx.recommend?.store;
  if (!ctx.viewer || !store) return posts.trendingShorts(ctx, cursor, limit);
  const { items, next } = await serve(ctx, ctx.viewer.id, "short", cursor, limit);
  // Seen Shorts leave the ranked list; with nothing new the feed shows the trending ones again instead of an empty box
  if (!cursor && !items.length) return posts.trendingShorts(ctx, undefined, limit);
  return { items: await posts.hydrate(ctx, items.map((i) => i.id)), next };
}

/** Drama "For you": one card per series. Anonymous viewers get the shelf order. */
export async function dramaForYou(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<DramaFeedItem>> {
  if (!ctx.viewer || !ctx.recommend?.store) return drama.feed(ctx, cursor, limit);
  const { items, next } = await serve(ctx, ctx.viewer.id, "series", cursor, limit);
  return { items: await drama.feedByIds(ctx, items.map((i) => i.id)), next };
}

/**
 * One page of the viewer's cached list, or a new list when there is none to continue. Cursor = (list id, offset);
 * the end of a list hands out a cursor past it, which makes the next call rank a new list without the items served.
 */
async function serve(ctx: Ctx, viewerId: string, feed: Feed, cursor: string | undefined, limit: number): Promise<{ items: ListItem[]; next: string | null }> {
  const store = ctx.recommend!.store!;
  const s = await settings(ctx);
  const c = decodeCursor(cursor);
  const req: ReadRequest = {
    listId: c?.[0] ?? null,
    offset: Math.max(0, Number(c?.[1]) || 0),
    limit,
    maxAgeMs: s.cacheMs,
    seenTtlMs: s.seenMs,
    affinityHalfLifeMs: s.affinityHalfLifeMs,
    affinityLimit: s.affinityAuthors,
    since: ctx.now - s.maxAgeMs,
    now: ctx.now,
  };
  const r = await store.read(viewerId, feed, req);
  let listId: string;
  let offset: number;
  let items: ListItem[];
  let total: number;
  if ("hit" in r) {
    ({ listId, offset, items, total } = r.hit);
  } else {
    const list = await buildList(ctx, viewerId, feed, r.miss, s);
    listId = newId(ctx.now);
    offset = 0;
    items = list.slice(0, limit);
    total = list.length;
    if (list.length) await store.write(viewerId, feed, { listId, items: list, served: items.length, now: ctx.now });
  }
  const events = ctx.recommend?.events;
  if (events) for (const [i, it] of items.entries()) events.write({ index: viewerId, blobs: ["impression", feed, it.id, it.a, it.src], doubles: [offset + i, it.s] });
  // Promoted impressions are what a boost pays for (boost module); CounterShard merges them into the running boost.
  for (const it of items) if (it.src === "promoted") await ctx.realtime.bumpCounter(boostCounterKey(it.id, ctx.now), "views", 1);
  return { items, next: total ? encodeCursor([listId, offset + items.length]) : null };
}

/** A candidate row in the shape both feeds share: author, time, raw interactions and a text sample for the language. */
interface Row {
  id: string;
  author_id: string;
  created_at: number;
  nsfw: number;
  interactions: number;
  views: number;
  text: string;
  boost_until: number | null;
}

/** Interactions per view weigh replies and reposts above likes; views alone never raise a score. */
const POST_COLS = "id, author_id, created_at, nsfw, likes * 2 + replies * 3 + reposts * 4 AS interactions, views, substr(text, 1, 200) AS text, boost_until";
/** For a series the interaction is a follow; time is its latest episode. */
const SERIES_COLS = "id, lead_id AS author_id, COALESCE(last_episode_at, created_at) AS created_at, nsfw, followers * 3 AS interactions, views, title || ' ' || substr(synopsis, 1, 200) AS text, NULL AS boost_until";

interface Sources {
  trending: Row[];
  affinity: Row[];
  creator: Row[];
  /** Recent posts in the topics the viewer follows */
  topic: Row[];
  fresh: Row[];
  promoted: Row[];
  byIds(ids: string[]): Promise<Row[]>;
}

async function chunked(ids: string[], f: (part: string[]) => Promise<Row[]>): Promise<Row[]> {
  const parts: Promise<Row[]>[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) parts.push(f(ids.slice(i, i + CHUNK)));
  return (await Promise.all(parts)).flat();
}

/** Public, published and past the AI check (posts.PUBLIC_POSTS: no private authors, no blocked or muted ones) */
const LIVE_POST_ROWS = `${posts.PUBLIC_POSTS} AND p.ai_status IS NULL AND p.kind IN ('post', 'quote')`;

/** Index hints of the post sources; the Shorts feed reads its own partial indexes */
const POST_INDEX = { author: "posts_author", trending: "posts_trending" };
const SHORT_INDEX = { author: "posts_author_shorts", trending: "posts_shorts_trending", recent: "posts_shorts_recent" };

async function postSources(ctx: Ctx, viewerId: string, authors: string[], s: Settings, short: boolean): Promise<Sources> {
  const db = ctx.db.get("content");
  const LIVE_POSTS = short ? `${LIVE_POST_ROWS} AND p.short = 1` : LIVE_POST_ROWS;
  const idx = short ? SHORT_INDEX : POST_INDEX;
  const minId = idFloor(ctx.now - s.maxAgeMs);
  const [ex, pool, tags] = await Promise.all([graph.excludedAuthors(ctx), creator.poolAuthors(ctx, s.creatorAuthors), accounts.interests(ctx, viewerId)]);
  const creators = pool.slice(0, CHUNK);
  const [affinity, trending, fresh, promoted, creatorRows, topicRows] = await Promise.all([
    authors.length
      ? many<Row>(
          db,
          `SELECT ${POST_COLS} FROM posts p INDEXED BY ${idx.author}
            WHERE p.author_id IN (${placeholders(authors.length)}) AND p.kind <> 'reply' AND ${LIVE_POSTS} AND p.id > ?
            ORDER BY p.id DESC LIMIT 100`,
          ...authors,
          ex,
          minId,
        )
      : [],
    many<Row>(db, `SELECT ${POST_COLS} FROM posts p INDEXED BY ${idx.trending} WHERE ${LIVE_POSTS} ORDER BY p.score DESC, p.id DESC LIMIT ?`, ex, s.trendingK),
    s.exploreCount > 0 ? many<Row>(db, `SELECT ${POST_COLS} FROM posts p ${short ? `INDEXED BY ${SHORT_INDEX.recent}` : ""} WHERE p.id > ? AND ${LIVE_POSTS} ORDER BY p.id DESC LIMIT ?`, minId, ex, FRESH_POOL) : [],
    s.promotedEvery > 0
      ? many<Row>(db, `SELECT ${POST_COLS} FROM posts p INDEXED BY posts_boosted WHERE p.boost_until > ? AND ${LIVE_POSTS} ORDER BY p.boost_until DESC LIMIT ?`, ctx.now, ex, PROMOTED_POOL)
      : [],
    creators.length
      ? many<Row>(
          db,
          `SELECT ${POST_COLS} FROM posts p INDEXED BY ${idx.author}
            WHERE p.author_id IN (${placeholders(creators.length)}) AND p.kind <> 'reply' AND ${LIVE_POSTS} AND p.id > ?
            ORDER BY p.id DESC LIMIT ?`,
          ...creators,
          ex,
          minId,
          CREATOR_POOL,
        )
      : [],
    tags.length
      ? many<Row>(
          db,
          `SELECT ${POST_COLS} FROM hashtags h JOIN posts p ON p.id = h.post_id
            WHERE h.tag IN (SELECT value FROM json_each(?)) AND h.post_id > ? AND ${LIVE_POSTS}
            ORDER BY h.post_id DESC LIMIT ?`,
          JSON.stringify(tags),
          minId,
          ex,
          TOPIC_POOL,
        )
      : [],
  ]);
  return {
    affinity,
    creator: creatorRows,
    topic: topicRows,
    trending,
    fresh,
    promoted,
    byIds: (ids) => chunked(ids, (part) => many<Row>(db, `SELECT ${POST_COLS} FROM posts p WHERE p.id IN (${placeholders(part.length)}) AND ${LIVE_POSTS}`, ...part, ex)),
  };
}

const LIVE_SERIES = "status IN ('ongoing', 'completed') AND episodes > 0";

async function seriesSources(ctx: Ctx, authors: string[], s: Settings): Promise<Sources> {
  const db = ctx.db.get("content");
  const [affinity, trending, fresh] = await Promise.all([
    authors.length
      ? many<Row>(db, `SELECT ${SERIES_COLS} FROM series INDEXED BY series_lead WHERE lead_id IN (${placeholders(authors.length)}) AND ${LIVE_SERIES} ORDER BY id DESC LIMIT 100`, ...authors)
      : [],
    many<Row>(db, `SELECT ${SERIES_COLS} FROM series INDEXED BY series_rank WHERE ${LIVE_SERIES} ORDER BY score DESC, id DESC LIMIT ?`, s.trendingK),
    s.exploreCount > 0 ? many<Row>(db, `SELECT ${SERIES_COLS} FROM series INDEXED BY series_updated WHERE status = 'ongoing' AND episodes > 0 ORDER BY last_episode_at DESC, id DESC LIMIT ?`, FRESH_POOL) : [],
  ]);
  return {
    affinity,
    creator: [],
    topic: [],
    trending,
    fresh,
    promoted: [],
    byIds: (ids) => chunked(ids, (part) => many<Row>(db, `SELECT ${SERIES_COLS} FROM series WHERE id IN (${placeholders(part.length)}) AND ${LIVE_SERIES}`, ...part)),
  };
}

// Shorts are posts: the same vector ids, told apart by the metadata kind
const PREFIX: Record<Feed, string> = { post: "p:", series: "s:", short: "p:" };

/** What is embedded: posts (Shorts among them, kind "short" in the metadata) and series */
type IndexedFeed = Exclude<Feed, "short">;

/** Vector id of a post or series in the recommendation index */
export function vectorId(feed: Feed, id: string): string {
  return PREFIX[feed] + id;
}

async function viewerPrefs(ctx: Ctx, viewerId: string): Promise<{ nsfw: boolean; language: string; preferHumans: boolean; skipTopics: Set<string> }> {
  const [me, minAge] = await Promise.all([
    one<{ birthday: string | null; nsfw_display: NsfwDisplay; locale: string; prefer_humans: number; not_interested_topics: string }>(
      ctx.db.get("core"),
      "SELECT birthday, nsfw_display, locale, prefer_humans, not_interested_topics FROM accounts WHERE id = ?",
      viewerId,
    ),
    ctx.config.get<number>("age.min_nsfw", CONFIG_DEFAULTS["age.min_nsfw"]),
  ]);
  return {
    nsfw: me ? accounts.nsfwDisplayOf(me.birthday, me.nsfw_display, minAge, ctx.now) !== "hide" : false,
    language: localeLanguage(me?.locale),
    preferHumans: !!me?.prefer_humans,
    skipTopics: new Set((me ? (JSON.parse(me.not_interested_topics) as string[]) : []).map((t) => t.toLowerCase())),
  };
}

/** Authors whose tier has priority placement (tiers[n].priority, Blue; gold check counts as Blue), and the Characters */
async function authorFlags(ctx: Ctx, ids: string[]): Promise<{ priority: Set<string>; characters: Set<string> }> {
  const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", CONFIG_DEFAULTS.tiers);
  const priority = new Set<string>();
  const characters = new Set<string>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const rows = await many<{ id: string; kind: string; tier: number; verified: string | null }>(ctx.db.get("core"), `SELECT id, kind, tier, verified FROM accounts WHERE id IN (${placeholders(part.length)})`, ...part);
    for (const r of rows) {
      if (tiers[String(effectiveTier(r.tier, r.verified))]?.priority) priority.add(r.id);
      if (r.kind === "character") characters.add(r.id);
    }
  }
  return { priority, characters };
}

/** Stage one (candidates) and two (ranking) for one viewer. Exported for tests. */
export async function buildList(ctx: Ctx, viewerId: string, feed: Feed, profile: Profile, s: Settings): Promise<ListItem[]> {
  const prefs = await viewerPrefs(ctx, viewerId);
  const vectors = ctx.recommend?.vectors;
  const authors = profile.affinity.filter((a) => a.score > 0).slice(0, s.affinityAuthors).map((a) => a.id);
  const filter: VectorFilter = { kind: feed, ...(prefs.nsfw ? {} : { nsfw: false }), ...(feed !== "series" ? { created_at: { $gte: Math.floor((ctx.now - s.maxAgeMs) / 1000) } } : {}) };
  // A failing index costs the vector sources only; the rest of the feed still ranks.
  const near = (v: number[] | null) =>
    vectors && v
      ? vectors.query(v, { topK: s.vectorTopK, filter }).catch((e: unknown) => {
          ctx.log.warn("recommend.vectors", { err: String(e) });
          return [];
        })
      : Promise.resolve([]);
  const [src, hits, avoidHits] = await Promise.all([feed === "series" ? seriesSources(ctx, authors, s) : postSources(ctx, viewerId, authors, s, feed === "short"), near(profile.interest), near(profile.avoid)]);

  const rows = new Map<string, Row>();
  const sources = new Map<string, Set<Source>>();
  const add = (r: Row, source: Source) => {
    rows.set(r.id, r);
    const set = sources.get(r.id) ?? new Set<Source>();
    set.add(source);
    sources.set(r.id, set);
  };
  for (const r of src.affinity) add(r, "affinity");
  for (const r of src.creator) add(r, "creator");
  for (const r of src.topic) add(r, "topic");
  src.trending.forEach((r) => add(r, "trending"));
  const similarity = new Map<string, number>();
  for (const h of hits) if (h.id.startsWith(PREFIX[feed])) similarity.set(h.id.slice(2), h.score);
  // Neighbours of what the viewer marked "not interested"; only close ones count, so a broad dislike sum stays mild.
  const avoid = new Map<string, number>();
  for (const h of avoidHits) if (h.id.startsWith(PREFIX[feed]) && h.score >= s.avoidSimilarity) avoid.set(h.id.slice(2), h.score);
  const followed = profile.followed ?? [];
  const missing = [...new Set([...similarity.keys(), ...followed.map((f) => f.id)])].filter((id) => !rows.has(id));
  const fetched = new Map((await src.byIds(missing)).map((r) => [r.id, r]));
  for (const id of similarity.keys()) {
    const r = rows.get(id) ?? fetched.get(id);
    if (r) add(r, "vector");
  }
  for (const f of followed) {
    const r = rows.get(f.id) ?? fetched.get(f.id);
    if (r) add(r, "follow");
  }

  const seen = new Set(profile.seen);
  const hiddenAuthors = new Set(profile.hiddenAuthors);
  const skipped = (r: Row) => prefs.skipTopics.size > 0 && topics.extractHashtags(r.text).some((t) => prefs.skipTopics.has(t.toLowerCase()));
  const eligible = (r: Row) => !seen.has(r.id) && !hiddenAuthors.has(r.author_id) && r.author_id !== viewerId && (prefs.nsfw || !r.nsfw) && !skipped(r);
  // Boosted posts are only shown in promoted slots, never ranked organically.
  for (const [id, r] of rows) if (!eligible(r) || (r.boost_until ?? 0) > ctx.now) rows.delete(id);
  const explore = shuffle(src.fresh.filter((r) => eligible(r) && !rows.has(r.id) && !((r.boost_until ?? 0) > ctx.now))).slice(0, s.exploreCount);
  for (const r of explore) add(r, "explore");
  const promoted = src.promoted.filter(eligible);

  const authorIds = [...new Set([...[...rows.values()].map((r) => r.author_id), ...promoted.map((r) => r.author_id)])];
  const [vis, { priority, characters }] = await Promise.all([graph.visibility(ctx, authorIds, viewerId), authorFlags(ctx, authorIds)]);
  const visible = (r: Row) => !vis.hidden.has(r.author_id) && !vis.filtered.has(r.author_id);

  const trendRank = new Map(src.trending.map((r, i) => [r.id, 1 - i / Math.max(1, src.trending.length)]));
  const affinity = new Map(profile.affinity.map((a) => [a.id, a.score]));
  const followedAuthors = new Set(followed.map((f) => f.authorId));
  const cands: Candidate[] = [];
  for (const r of rows.values()) {
    if (!visible(r)) continue;
    cands.push({
      id: r.id,
      authorId: r.author_id,
      createdAt: r.created_at,
      sources: sources.get(r.id)!,
      similarity: similarity.get(r.id) ?? 0,
      avoid: avoid.get(r.id) ?? 0,
      trending: trendRank.get(r.id) ?? 0,
      engagement: r.interactions / (r.views + s.engagementPrior),
      followed: followedAuthors.has(r.author_id),
      affinity: affinity.get(r.author_id) ?? 0,
      priority: priority.has(r.author_id),
      languageMatch: !!prefs.language && languageOf(r.text) === prefs.language,
      lessCharacter: prefs.preferHumans && characters.has(r.author_id),
    });
  }
  const list = rank(cands, { weights: s.weights, now: ctx.now, freshnessHalfLifeMs: s.freshnessMs, authorPenalty: s.authorPenalty, maxPerAuthor: s.maxPerAuthor, size: s.listSize });
  const slots = s.promotedEvery > 0 ? Math.floor(list.length / s.promotedEvery) + 1 : 0;
  const ads = promoted.filter(visible).slice(0, slots).map((r): ListItem => ({ id: r.id, a: r.author_id, s: 0, src: "promoted" }));
  return withPromoted(list, ads, s.promotedEvery);
}

function shuffle<T>(xs: T[]): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
  return xs;
}

// ---------- Jobs (off the request path) ----------

/**
 * recommend.index: embed a published post or live series and upsert its vector, or drop the vector when it is no
 * longer eligible (removed, taken down, unpublished, edited to empty). Being idempotent, it doubles as the deletion job.
 */
export async function indexItem(ctx: Ctx, subject: IndexedFeed, id: string): Promise<void> {
  const vectors = ctx.recommend?.vectors;
  if (!vectors) return;
  const vid = vectorId(subject, id);
  const db = ctx.db.get("content");
  const row =
    subject === "post"
      ? await one<{ author_id: string; text: string; nsfw: number; created_at: number; short: number }>(
          db,
          "SELECT author_id, text, nsfw, created_at, short FROM posts WHERE id = ? AND status = 'published' AND visibility = 'public' AND ai_status IS NULL AND kind IN ('post', 'quote')",
          id,
        )
      : await one<{ author_id: string; text: string; nsfw: number; created_at: number; short?: number }>(
          db,
          "SELECT lead_id AS author_id, title || char(10) || synopsis AS text, nsfw, created_at FROM series WHERE id = ? AND status IN ('ongoing', 'completed')",
          id,
        );
  const text = row ? embeddingText([row.text]) : "";
  if (!row || !text) {
    await vectors.deleteByIds([vid]);
    return;
  }
  const model = ctx.recommend?.model;
  if (!model?.embed) return;
  const [values] = await model.embed([text], "recommend");
  if (!values) return;
  await vectors.upsert([{ id: vid, values, metadata: { kind: row.short ? "short" : subject, nsfw: !!row.nsfw, author: row.author_id, created_at: Math.floor(row.created_at / 1000), lang: languageOf(text) } }]);
}

/**
 * Backfill: queue recommend.index for one page of published posts (or live series) after the cursor, oldest first.
 * The admin console calls it until `next` is null, once after the index is created.
 */
export async function reindexPage(ctx: Ctx, subject: IndexedFeed, cursor: string | undefined, limit: number): Promise<{ queued: number; next: string | null }> {
  const after = decodeCursor(cursor)?.[0] ?? "";
  const rows = await many<{ id: string }>(
    ctx.db.get("content"),
    subject === "post"
      ? "SELECT id FROM posts WHERE id > ? AND status = 'published' AND kind IN ('post', 'quote') ORDER BY id LIMIT ?"
      : "SELECT id FROM series WHERE id > ? AND status IN ('ongoing', 'completed') ORDER BY id LIMIT ?",
    after,
    limit,
  );
  await ctx.jobs.dispatchMany(rows.map((r) => ({ type: "recommend.index" as const, subject, id: r.id })));
  const last = rows[rows.length - 1];
  return { queued: rows.length, next: rows.length === limit && last ? encodeCursor([last.id]) : null };
}

/** Account deletion: drop the vectors of the account's published posts and its series. Run before they are removed. */
export async function forgetAuthor(ctx: Ctx, authorId: string): Promise<void> {
  const vectors = ctx.recommend?.vectors;
  if (!vectors) return;
  const db = ctx.db.get("content");
  const [p, s] = await Promise.all([
    many<{ id: string }>(db, "SELECT id FROM posts INDEXED BY posts_author WHERE author_id = ? AND status = 'published' AND kind <> 'reply'", authorId),
    many<{ id: string }>(db, "SELECT id FROM series INDEXED BY series_lead WHERE lead_id = ?", authorId),
  ]);
  const ids = [...p.map((r) => vectorId("post", r.id)), ...s.map((r) => vectorId("series", r.id))];
  // Vectorize takes at most 1000 ids per call.
  for (let i = 0; i < ids.length; i += 1000) await vectors.deleteByIds(ids.slice(i, i + 1000));
}

/** "Not interested" on a post in a feed, or a series (series menu); applied off the request path by the recommend.signal job. */
export async function notInterested(ctx: Ctx, accountId: string, id: string, subject: "post" | "series" = "post"): Promise<void> {
  await ctx.jobs.dispatch({ type: "recommend.signal", accountId, signal: "not_interested", subject, id });
}

/** "Stop recommending this account" (profile menu): "not interested" with an account as the subject. */
export async function stopRecommending(ctx: Ctx, accountId: string, authorId: string): Promise<void> {
  if (authorId === accountId) throw new AppError("bad_request");
  await ctx.jobs.dispatch({ type: "recommend.signal", accountId, signal: "not_interested", subject: "account", id: authorId });
}

/**
 * recommend.signal: feed one interaction into the account's UserHub, as the item's vector (interest) and its author
 * (affinity), weighted by `recommend.signals`. "Not interested" goes the other way (SignalInput.negative). Interactions
 * with one's own content are ignored.
 */
export async function applySignal(ctx: Ctx, job: Extract<Job, { type: "recommend.signal" }>): Promise<void> {
  const store = ctx.recommend?.store;
  if (!store) return;
  const s = await settings(ctx);
  const weight = s.signals[job.signal] ?? 0;
  if (weight <= 0) return;
  if (job.subject === "topic") {
    const model = ctx.recommend?.model;
    const text = embeddingText([job.id]);
    if (!model?.embed || !text) return;
    const [vector] = await model.embed([text], "recommend");
    if (vector) await store.signal(job.accountId, { authorId: null, vector, weight, now: ctx.now, interestHalfLifeMs: s.interestHalfLifeMs, affinityHalfLifeMs: s.affinityHalfLifeMs });
    return;
  }
  const hideAuthor = job.signal === "not_interested" && job.subject === "account";
  const negative = job.signal === "not_interested" && job.subject !== "account" ? { feed: job.subject, itemId: job.id } : undefined;
  const db = ctx.db.get("content");
  let authorId: string | null = null;
  if (job.subject === "account") authorId = job.id;
  else if (job.subject === "post") authorId = (await one<{ author_id: string }>(db, "SELECT author_id FROM posts WHERE id = ? AND status = 'published'", job.id))?.author_id ?? null;
  else authorId = (await one<{ lead_id: string }>(db, "SELECT lead_id FROM series WHERE id = ? AND status <> 'removed'", job.id))?.lead_id ?? null;
  if (!authorId || authorId === job.accountId) return;
  const vectors = ctx.recommend?.vectors;
  const vector = job.subject !== "account" && vectors ? ((await vectors.getByIds([vectorId(job.subject, job.id)]))[0]?.values ?? null) : null;
  await store.signal(job.accountId, { authorId, vector, weight, negative, hideAuthor, now: ctx.now, interestHalfLifeMs: s.interestHalfLifeMs, affinityHalfLifeMs: s.affinityHalfLifeMs });
  ctx.recommend?.events?.write({ index: job.accountId, blobs: ["interaction", job.signal, job.id, authorId], doubles: [weight] });
}
