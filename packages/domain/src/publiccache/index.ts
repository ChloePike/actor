import { FEATURED_PLACEMENTS, GROWTH_PERIODS, type AccountCard, type DramaShelfSections, type FeaturedItem, type FeaturedPlacement, type GrowthPeriod, type LiveAnnouncement, type Page, type PostDetailView, type PostView, type ProfileView, type RisingCharacterCard, type SeriesCard, type SeriesView, type TopicView } from "@app/contracts";
import { AppError } from "@app/core";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import * as drama from "../drama/index.ts";
import * as featured from "../featured/index.ts";
import * as posts from "../posts/index.ts";
import * as system from "../system/index.ts";
import * as topics from "../topics/index.ts";
import * as profiles from "./profile.ts";

export const profileView = profiles.view;

/**
 * Snapshots of public reads in the `PublicCache` port (KV), for signed-out viewers only: the same answer for everyone,
 * read by many, so one copy serves every colo.
 *
 * - Lists (first page, default size): rebuilt by the 10-minute cron (`refreshLists`), one writer per key. A read that
 *   finds no key computes from D1 and writes nothing.
 * - Post pages and profiles: written by `public.refresh` jobs after a change and by the cron for the entries the lists
 *   show; deleted when the item is gone or no longer public.
 * Every key carries `KEY_VERSION`, so a changed shape ships under a new prefix instead of being read by old code.
 * Entries expire (`LIST_TTL`, `ENTITY_TTL`) so a path that forgets to refresh is bounded by the expiry.
 */
export const KEY_VERSION = "v1";
export const LIST_TTL = 3600;
export const ENTITY_TTL = 600;

/** The page size the web app asks for; other sizes and every cursor page read D1 */
const PAGE = 20;
const SUGGESTED = 5;

const key = (...parts: string[]) => [KEY_VERSION, ...parts].join(":");

/** Signed-out first page of the default size: from the snapshot when there is one, else computed */
async function through<T>(ctx: Ctx, k: string, paging: { cursor?: string; limit: number }, def: number, compute: () => Promise<T>): Promise<T> {
  if (ctx.viewer || !ctx.publicCache || paging.cursor || paging.limit !== def) return compute();
  return (await ctx.publicCache.get<T>(k)) ?? compute();
}

export const exploreCharacters = (ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<AccountCard>> =>
  through(ctx, key("list", "characters"), { cursor, limit }, PAGE, async () => featured.curate(ctx, "characters", await accounts.popularCharacters(ctx, cursor, limit), !cursor, (ids) => accounts.cardsByIds(ctx, ids)));

export const exploreTopics = (ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<TopicView>> =>
  through(ctx, key("list", "topics"), { cursor, limit }, PAGE, () => topics.trending(ctx, cursor, limit));

export const exploreRisingCharacters = (ctx: Ctx, period: GrowthPeriod, cursor: string | undefined, limit: number): Promise<Page<RisingCharacterCard>> =>
  through(ctx, key("list", "rising-characters", period), { cursor, limit }, PAGE, async () =>
    featured.curate(ctx, "rising", await accounts.risingCharacters(ctx, cursor, limit, period), !cursor, (ids) => accounts.risingByIds(ctx, ids, period)),
  );

export const exploreRisingPeople = (ctx: Ctx, period: GrowthPeriod, cursor: string | undefined, limit: number): Promise<Page<RisingCharacterCard>> =>
  through(ctx, key("list", "rising-people", period), { cursor, limit }, PAGE, () => accounts.risingAccounts(ctx, "human", cursor, limit, period));

export const explorePosts = (ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<PostView>> =>
  through(ctx, key("list", "posts"), { cursor, limit }, PAGE, () => posts.trending(ctx, cursor, limit));

export const exploreDrama = (ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<SeriesCard>> =>
  through(ctx, key("list", "drama"), { cursor, limit }, PAGE, async () => featured.curate(ctx, "drama", await drama.ranking(ctx, cursor, limit), !cursor, (ids) => drama.viewsByIds(ctx, ids)));

/** Signed-out suggestions have no topic seeds: the pinned onboarding slots, then the top accounts. Fewer are the first of the snapshot */
export const suggestedSignedOut = async (ctx: Ctx, limit: number): Promise<AccountCard[]> => {
  const n = Math.max(limit, SUGGESTED);
  const all = await through(ctx, key("list", "suggested"), { limit: n }, SUGGESTED, async () => {
    const pinned = (await featured.liveIds(ctx, "onboarding")).filter((i) => i.subject === "account").map((i) => i.id);
    return accounts.suggestions(ctx, [], n, pinned);
  });
  return all.slice(0, limit);
};

export const dramaShelf = (ctx: Ctx, genre: Parameters<typeof drama.shelf>[3], cursor: string | undefined, limit: number): Promise<Page<SeriesView>> =>
  through(ctx, key("list", "shelf", genre ?? "all"), { cursor, limit }, PAGE, () => drama.shelf(ctx, cursor, limit, genre));

export const dramaChart = (ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<SeriesView>> =>
  through(ctx, key("list", "chart"), { cursor, limit }, PAGE, async () => featured.curate(ctx, "drama", await drama.weeklyChart(ctx, cursor, limit), !cursor, (ids) => drama.viewsByIds(ctx, ids)));

export const dramaSections = (ctx: Ctx, locale: string): Promise<DramaShelfSections> =>
  through(ctx, key("list", "sections", locale), { limit: PAGE }, PAGE, async () => drama.sections(ctx, locale, (await featured.liveIds(ctx, "drama")).map((i) => i.id)));


export const featuredSlots = (ctx: Ctx, placement: FeaturedPlacement): Promise<FeaturedItem[]> =>
  through(ctx, key("list", "featured", placement), { limit: PAGE }, PAGE, () => featured.live(ctx, placement));

export const copyValues = (ctx: Ctx, locale: string): Promise<Record<string, string>> =>
  through(ctx, key("list", "copy", locale), { limit: PAGE }, PAGE, async () => Object.fromEntries((await system.copyOverrides(ctx, locale)).map((r) => [r.key, r.value])));

export const liveAnnouncements = (ctx: Ctx, locale: string): Promise<LiveAnnouncement[]> =>
  through(ctx, key("list", "announcements", locale), { limit: PAGE }, PAGE, () => system.live(ctx, null, locale));

export const topic = (ctx: Ctx, tag: string): Promise<TopicView> => through(ctx, key("topic", tag), { limit: PAGE }, PAGE, () => topics.topic(ctx, tag));

export const topicTop = (ctx: Ctx, tag: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> =>
  through(ctx, key("topic-top", tag), { cursor, limit }, PAGE, () => topics.topPosts(ctx, tag, cursor, limit));

/** How many trending topics get their page and top posts precomputed */
const HOT_TOPICS = 20;

/** The public post page for a signed-out viewer */
export async function postPage(ctx: Ctx, id: string): Promise<PostDetailView> {
  if (!ctx.viewer && ctx.publicCache) {
    const hit = await ctx.publicCache.get<PostDetailView>(key("post", id));
    if (hit) return hit;
  }
  return posts.detail(ctx, id);
}

/** The public profile for a signed-out viewer; null when nothing is kept (the route builds it from D1) */
export async function profileSnapshot(ctx: Ctx, username: string): Promise<ProfileView | null> {
  if (ctx.viewer || !ctx.publicCache) return null;
  return ctx.publicCache.get<ProfileView>(key("profile", username.toLowerCase()));
}

/** Writes or drops the post page snapshot from what a signed-out viewer would get now */
export async function refreshPost(ctx: Ctx, id: string): Promise<void> {
  const cache = ctx.publicCache;
  if (!cache) return;
  const anon: Ctx = { ...ctx, viewer: null };
  try {
    await cache.put(key("post", id), await posts.detail(anon, id), ENTITY_TTL);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    await cache.delete(key("post", id));
  }
}

/** Writes or drops the profile snapshot; `dropName` is a username the account left */
export async function refreshProfile(ctx: Ctx, accountId: string, dropName?: string): Promise<void> {
  const cache = ctx.publicCache;
  if (!cache) return;
  if (dropName) await cache.delete(key("profile", dropName.toLowerCase()));
  const a = await accounts.byId(ctx, accountId);
  if (!a?.username) return;
  const anon: Ctx = { ...ctx, viewer: null };
  try {
    await cache.put(key("profile", a.username.toLowerCase()), await profiles.view(anon, a), ENTITY_TTL);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    await cache.delete(key("profile", a.username.toLowerCase()));
  }
}

export type ListScope = "featured" | "copy" | "announcements" | "topics" | "charts";

type ListSpec = { scope: ListScope | null; key: string; compute: () => Promise<unknown> };

/** Every list snapshot with the console edit that changes it (`scope`, null for lists no edit touches directly) */
function listSpecs(anon: Ctx, locales: string[]): ListSpec[] {
  const at = (scope: ListScope | null, k: string, compute: () => Promise<unknown>): ListSpec => ({ scope, key: k, compute });
  return [
    at("charts", key("list", "characters"), () => exploreCharacters(anon, undefined, PAGE)),
    at("topics", key("list", "topics"), () => exploreTopics(anon, undefined, PAGE)),
    at(null, key("list", "posts"), () => explorePosts(anon, undefined, PAGE)),
    at("charts", key("list", "drama"), () => exploreDrama(anon, undefined, PAGE)),
    at("featured", key("list", "suggested"), () => suggestedSignedOut(anon, SUGGESTED)),
    at(null, key("list", "shelf", "all"), () => dramaShelf(anon, undefined, undefined, PAGE)),
    at("charts", key("list", "chart"), () => dramaChart(anon, undefined, PAGE)),
    ...GROWTH_PERIODS.flatMap((p): ListSpec[] => [
      at("charts", key("list", "rising-characters", p), () => exploreRisingCharacters(anon, p, undefined, PAGE)),
      at(null, key("list", "rising-people", p), () => exploreRisingPeople(anon, p, undefined, PAGE)),
    ]),
    ...FEATURED_PLACEMENTS.map((p) => at("featured", key("list", "featured", p), () => featuredSlots(anon, p))),
    ...locales.flatMap((l): ListSpec[] => [
      at("featured", key("list", "sections", l), () => dramaSections(anon, l)),
      at("copy", key("list", "copy", l), () => copyValues(anon, l)),
      at("announcements", key("list", "announcements", l), () => liveAnnouncements(anon, l)),
    ]),
  ];
}

/**
 * The `public.lists` job: after a console edit, rebuilds only the lists that edit changes, with the cron's builders.
 * `tag` is the topic that was blocked or curated: its page snapshots are rewritten, or dropped when it is hidden now.
 */
export async function refreshScope(ctx: Ctx, scope: ListScope, locales: string[], tag?: string): Promise<void> {
  const cache = ctx.publicCache;
  if (!cache) return;
  const anon: Ctx = { ...ctx, viewer: null, publicCache: undefined };
  for (const s of listSpecs(anon, locales).filter((x) => x.scope === scope)) {
    try {
      await cache.put(s.key, await s.compute(), LIST_TTL);
    } catch (e) {
      ctx.log.error("public_cache.list_failed", { key: s.key, err: String(e) });
    }
  }
  if (scope !== "topics" || !tag) return;
  try {
    await cache.put(key("topic", tag), await topics.topic(anon, tag), LIST_TTL);
    await cache.put(key("topic-top", tag), await topics.topPosts(anon, tag, undefined, PAGE), LIST_TTL);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    await cache.delete(key("topic", tag));
    await cache.delete(key("topic-top", tag));
  }
}

/**
 * The cron's job: rebuild every list as a signed-out viewer sees it, then the post pages, profiles and topics those
 * lists show (the hot ones). A failing list keeps its previous snapshot until it expires. `locales` come from the Worker.
 */
export async function refreshLists(ctx: Ctx, locales: string[]): Promise<void> {
  const cache = ctx.publicCache;
  if (!cache) return;
  const anon: Ctx = { ...ctx, viewer: null, publicCache: undefined };
  const lists = listSpecs(anon, locales).map((s) => [s.key, s.compute] as const);
  const hot = { posts: new Set<string>(), accounts: new Set<string>(), tags: new Set<string>() };
  for (const [k, compute] of lists) {
    try {
      const value = await compute();
      await cache.put(k, value, LIST_TTL);
      collect(value, hot);
    } catch (e) {
      ctx.log.error("public_cache.list_failed", { key: k, err: String(e) });
    }
  }
  for (const tag of (await topics.trending(anon, undefined, HOT_TOPICS).catch(() => ({ items: [] as TopicView[] }))).items.map((t) => t.tag)) hot.tags.add(tag);
  for (const tag of hot.tags) {
    try {
      await cache.put(key("topic", tag), await topics.topic(anon, tag), LIST_TTL);
      await cache.put(key("topic-top", tag), await topics.topPosts(anon, tag, undefined, PAGE), LIST_TTL);
    } catch (e) {
      ctx.log.error("public_cache.topic_failed", { tag, err: String(e) });
    }
  }
  for (const id of hot.posts) await refreshPost(ctx, id).catch((e) => ctx.log.error("public_cache.post_failed", { id, err: String(e) }));
  for (const id of hot.accounts) await refreshProfile(ctx, id).catch((e) => ctx.log.error("public_cache.profile_failed", { id, err: String(e) }));
}

/** Post and account ids in a list page, wherever the page nests them */
function collect(value: unknown, hot: { posts: Set<string>; accounts: Set<string> }): void {
  const items = Array.isArray(value) ? value : (value as { items?: unknown[] } | null)?.items;
  if (!Array.isArray(items)) return;
  for (const it of items) {
    const o = it as { id?: string; kind?: string; author?: { id: string }; username?: string; text?: string };
    if (o?.author?.id && o.id) {
      hot.posts.add(o.id);
      hot.accounts.add(o.author.id);
    } else if (o?.username && o.id) hot.accounts.add(o.id);
  }
}
