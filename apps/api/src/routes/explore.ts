import { ACCOUNT_SEARCH_FILTERS, GROWTH_PERIODS, TopicTag, type AccountCard, type Chart, type Page, type RisingCharacterCard, type SeriesView, type TopicView, type EpisodeSearchHit } from "@app/contracts";
import { AppError } from "@app/core";
import type { Context } from "hono";
import * as accounts from "@app/domain/accounts";
import * as drama from "@app/domain/drama";
import * as featured from "@app/domain/featured";
import * as posts from "@app/domain/posts";
import * as stories from "@app/domain/stories";
import * as topics from "@app/domain/topics";
import * as v from "valibot";
import type { AppEnv } from "../lib/app.ts";
import { router } from "../lib/app.ts";
import { viewerOf } from "../lib/guards.ts";
import { limitOf, query } from "../lib/validate.ts";

/** Rankings change every 10 minutes (score cron), so a short browser cache absorbs tab switching and refreshes. */
function cacheFor(c: Context<AppEnv>, seconds: number, viewerSpecific: boolean): void {
  c.header("cache-control", `${viewerSpecific && c.get("ctx").viewer ? "private" : "public"}, max-age=${seconds}`);
}

export function tagOf(c: Context<AppEnv>): string {
  const r = v.safeParse(TopicTag, c.req.param("tag"));
  if (!r.success) throw new AppError("bad_request", "invalid tag");
  return r.output;
}

/** Staff curation (admin console): hidden entries drop out (the page may come back short), pinned ones lead page one */
function curated<T extends { id: string }>(c: Context<AppEnv>, chart: Chart, page: Page<T>, pinnedItems: (ids: string[]) => Promise<T[]>): Promise<Page<T>> {
  return featured.curate(c.get("ctx"), chart, page, !c.req.query("cursor"), pinnedItems);
}

const AccountSearch = v.object({
  q: v.pipe(v.string(), v.maxLength(100)),
  kind: v.optional(v.picklist(["human", "character"])),
  /** "1": a mention picker; leaves out accounts the viewer may not @mention */
  mention: v.optional(v.picklist(["1"])),
  filter: v.optional(v.picklist(ACCOUNT_SEARCH_FILTERS)),
});

const Rising = v.object({ period: v.optional(v.picklist(GROWTH_PERIODS), "week"), rings: v.optional(v.literal("1")) });

/** The viewer's position from the browser, for one request; never stored */
const Nearby = v.object({
  lat: v.pipe(v.string(), v.transform(Number), v.number(), v.minValue(-90), v.maxValue(90)),
  lng: v.pipe(v.string(), v.transform(Number), v.number(), v.minValue(-180), v.maxValue(180)),
});

/** Explore Character cards show their Story ring; one grouped read for the page */
async function withRings(c: Context<AppEnv>, page: Page<RisingCharacterCard>): Promise<Page<RisingCharacterCard>> {
  const ctx = c.get("ctx");
  if (!ctx.viewer || !page.items.length) return page;
  const rings = new Map((await stories.rings(ctx, page.items.map((a) => a.id))).map((r) => [r.account.id, { total: r.total, unseen: r.unseen }]));
  return { ...page, items: page.items.map((a) => ({ ...a, stories: rings.get(a.id) ?? null })) };
}

/** A plain search box: series titles, topic prefixes */
const TextSearch = v.object({ q: v.pipe(v.string(), v.maxLength(100)) });

export const exploreRoutes = router()
  .get("/explore/characters", async (c) => {
    const ctx = c.get("ctx");
    const page = await curated(c, "characters", await accounts.popularCharacters(ctx, c.req.query("cursor"), limitOf(c)), (ids) => accounts.cardsByIds(ctx, ids));
    cacheFor(c, 60, true);
    return c.json(page);
  })
  .get("/explore/topics", async (c) => {
    const page = await topics.trending(c.get("ctx"), c.req.query("cursor"), limitOf(c));
    cacheFor(c, 60, false);
    return c.json(page);
  })
  .get("/explore/characters/rising", async (c) => {
    const { period, rings } = query(c, Rising);
    const ctx = c.get("ctx");
    const page = await curated(c, "rising", await accounts.risingCharacters(ctx, c.req.query("cursor"), limitOf(c), period), (ids) => accounts.risingByIds(ctx, ids, period));
    cacheFor(c, 60, true);
    return c.json(rings ? await withRings(c, page) : page);
  })
  .get("/explore/people/rising", async (c) => {
    const { period } = query(c, Rising);
    const page = await accounts.risingAccounts(c.get("ctx"), "human", c.req.query("cursor"), limitOf(c), period);
    cacheFor(c, 60, true);
    return c.json(page);
  })
  // Trending posts by score (the 10-minute cron); the same public list anonymous home feeds get.
  .get("/explore/posts", async (c) => {
    const page = await posts.trending(c.get("ctx"), c.req.query("cursor"), limitOf(c));
    cacheFor(c, 60, true);
    return c.json(page);
  })
  // Nearby: public posts with a picked place close to the point the browser gave
  .get("/explore/nearby", async (c) => {
    const { lat, lng } = query(c, Nearby);
    const page = await posts.nearby(c.get("ctx"), lat, lng, c.req.query("cursor"), limitOf(c));
    c.header("cache-control", "private, no-store");
    return c.json(page);
  })
  // Suggested follows (right rail, onboarding), seeded by the viewer's topics.
  .get("/explore/suggested", async (c) => {
    const ctx = c.get("ctx");
    const viewer = ctx.viewer?.id;
    const seeds = viewer ? await topics.topAuthors(ctx, await accounts.interests(ctx, viewer), 30) : [];
    const pinned = (await featured.liveIds(ctx, "onboarding")).filter((i) => i.subject === "account").map((i) => i.id);
    const items = await accounts.suggestions(ctx, seeds, limitOf(c, 5, 30), pinned);
    cacheFor(c, 60, true);
    return c.json({ items } satisfies { items: AccountCard[] });
  })
  .get("/explore/drama", async (c) => {
    const ctx = c.get("ctx");
    const page = await curated(c, "drama", await drama.ranking(ctx, c.req.query("cursor"), limitOf(c)), (ids) => drama.viewsByIds(ctx, ids));
    // Series whose lead blocked the viewer are left out, so a signed-in viewer's list is their own.
    cacheFor(c, 60, true);
    return c.json(page);
  })
  .get("/topics/:tag", async (c) => {
    const t = await topics.topic(c.get("ctx"), tagOf(c));
    cacheFor(c, 60, true);
    return c.json(t);
  })
  .put("/topics/:tag/follow", async (c) => {
    await topics.follow(c.get("ctx"), viewerOf(c).id, tagOf(c), true);
    return c.body(null, 204);
  })
  .delete("/topics/:tag/follow", async (c) => {
    await topics.follow(c.get("ctx"), viewerOf(c).id, tagOf(c), false);
    return c.body(null, 204);
  })
  .get("/topics/:tag/posts", async (c) => c.json(await topics.latestPosts(c.get("ctx"), tagOf(c), c.req.query("cursor"), limitOf(c))))
  .get("/topics/:tag/top", async (c) => c.json(await topics.topPosts(c.get("ctx"), tagOf(c), c.req.query("cursor"), limitOf(c))))
  .get("/search/series", async (c) => {
    const { q } = query(c, TextSearch);
    const items = await drama.search(c.get("ctx"), q, limitOf(c));
    cacheFor(c, 30, true);
    return c.json({ items } satisfies { items: SeriesView[] });
  })
  .get("/search/episodes", async (c) => {
    const { q } = query(c, TextSearch);
    const items = await drama.searchEpisodes(c.get("ctx"), q, limitOf(c, 5, 30));
    cacheFor(c, 30, true);
    return c.json({ items } satisfies { items: EpisodeSearchHit[] });
  })
  .get("/search/topics", async (c) => {
    const { q } = query(c, TextSearch);
    const items = await topics.search(c.get("ctx"), q, limitOf(c, 8, 30));
    cacheFor(c, 30, false);
    return c.json({ items } satisfies { items: TopicView[] });
  })
  .get("/search/accounts", async (c) => {
    const { q, kind, mention, filter } = query(c, AccountSearch);
    const items = await accounts.search(c.get("ctx"), q, kind, limitOf(c), { mention: !!mention, filter });
    cacheFor(c, 30, true);
    return c.json({ items });
  });
