import { newId, type Job, type VectorFilter, type VectorIndex, type VectorMetadata } from "@app/core";
import { ScriptedProvider } from "@app/model";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, testRecommendStore, type TestEnv } from "../testing/index.ts";
import { applySignal, dramaForYou, forYou, indexItem, notInterested, type ListItem } from "./index.ts";
import { rank, withPromoted, type Candidate, type Weights } from "./rank.ts";
import { languageOf } from "./text.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

/** In-memory Vectorize: cosine over every stored vector, with the equality and $gte filters the feeds use. */
class FakeVectors implements VectorIndex {
  readonly items = new Map<string, { values: number[]; metadata: VectorMetadata }>();
  queries = 0;
  async query(vector: number[], opts: { topK: number; filter?: VectorFilter }) {
    this.queries++;
    const match = (m: VectorMetadata) =>
      Object.entries(opts.filter ?? {}).every(([k, f]) => (typeof f === "object" ? (f.$gte === undefined || (m[k] as number) >= f.$gte) : m[k] === f));
    return [...this.items]
      .filter(([, v]) => match(v.metadata))
      .map(([id, v]) => ({ id, score: cosine(vector, v.values) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, opts.topK);
  }
  async getByIds(ids: string[]) {
    return ids.flatMap((id) => (this.items.has(id) ? [{ id, values: this.items.get(id)!.values }] : []));
  }
  async upsert(vs: Array<{ id: string; values: number[]; metadata: VectorMetadata }>) {
    for (const v of vs) this.items.set(v.id, { values: v.values, metadata: v.metadata });
  }
  async deleteByIds(ids: string[]) {
    for (const id of ids) this.items.delete(id);
  }
}

function cosine(a: number[], b: number[]): number {
  let d = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i]! * (b[i] ?? 0);
    na += a[i]! ** 2;
    nb += (b[i] ?? 0) ** 2;
  }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
}

let env: TestEnv;
let vectors: FakeVectors;
let store: ReturnType<typeof testRecommendStore>;
let timelines: Map<string, Array<{ id: string; authorId: string; createdAt: number }>>;
/** Blobs of every Analytics Engine data point written */
let impressions: string[][];

const BASE_CONFIG = { "recommend.explore_count": 0, "recommend.promoted_every": 0, "recommend.max_per_author": 3 };

beforeEach(() => {
  env = testEnv({ ...BASE_CONFIG });
  vectors = new FakeVectors();
  timelines = new Map();
  store = testRecommendStore(timelines);
  impressions = [];
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, birthday, nsfw_display, locale, is_private, tier, created_at, updated_at) VALUES (?, 'human', ?, ?, ?, ?, ?, ?, ?, 0, 0)");
  // viewer: adult with NSFW off; adult: NSFW on; teen: NSFW on but under age
  add.run("viewer", "viewer", "Viewer", "1990-01-01", "hide", "en", 0, 0);
  add.run("adult", "adult", "Adult", "1990-01-01", "blur", "en", 0, 0);
  add.run("teen", "teen", "Teen", "2015-01-01", "show", "en", 0, 0);
  for (const a of ["cats", "dogs", "news", "spam", "blocker", "muted", "hidden", "blue"]) add.run(a, a, a, null, "hide", "en", a === "hidden" ? 1 : 0, a === "blue" ? 2 : 0);
});

type Ports = { vectors?: boolean; model?: boolean; store?: boolean };
function ctx(viewer: string | null, now = NOW, ports: Ports = { vectors: true, model: true, store: true }): Ctx {
  const c = testCtx(env, viewer ? { id: viewer, tier: 0 } : null, now);
  c.recommend = {
    vectors: ports.vectors ? vectors : undefined,
    model: ports.model ? new ScriptedProvider() : undefined,
    store: ports.store ? store : undefined,
    events: { write: (p) => void impressions.push(p.blobs) },
  };
  return c;
}

/** A published post; its id carries its creation time like real ids. */
function post(author: string, text: string, o: { ageH?: number; score?: number; likes?: number; views?: number; nsfw?: boolean; boostUntil?: number } = {}): string {
  const at = NOW - (o.ageH ?? 1) * HOUR;
  const id = newId(at);
  env.content
    .prepare("INSERT INTO posts (id, author_id, kind, text, nsfw, likes, views, score, boost_until, created_at, updated_at) VALUES (?, ?, 'post', ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, author, text, o.nsfw ? 1 : 0, o.likes ?? 0, o.views ?? 0, o.score ?? 0, o.boostUntil ?? null, at, at);
  return id;
}

async function indexAll() {
  const ids = env.content.prepare("SELECT id FROM posts").all() as Array<{ id: string }>;
  for (const { id } of ids) await indexItem(ctx(null), "post", id);
}

async function signal(accountId: string, sig: Extract<Job, { type: "recommend.signal" }>["signal"], subject: "post" | "series" | "account", id: string, now = NOW) {
  await applySignal(ctx(null, now), { type: "recommend.signal", accountId, signal: sig, subject, id });
}

const feedIds = async (viewer: string, cursor?: string, limit = 50, now = NOW, ports?: Ports) => forYou(ctx(viewer, now, ports), cursor, limit);
const authorsOf = (page: { items: Array<{ author: { id: string } }> }) => page.items.map((p) => p.author.id);

describe("ranking", () => {
  const w: Weights = { similarity: 3, affinity: 2, follow: 1.5, freshness: 1, engagement: 1.5, trending: 1, priority: 0.5, language: 0.5, explore: 1, avoid: 4, creator: 0.5, topic: 1, character: 2 };
  const cand = (id: string, authorId: string, o: Partial<Candidate> = {}): Candidate => ({
    id,
    authorId,
    createdAt: NOW,
    sources: new Set(["trending"]),
    similarity: 0,
    avoid: 0,
    trending: 0,
    engagement: 0,
    followed: false,
    affinity: 0,
    priority: false,
    languageMatch: false,
    ...o,
  });
  const opts = { weights: w, now: NOW, freshnessHalfLifeMs: 24 * HOUR, authorPenalty: 0.5, maxPerAuthor: 2, size: 10 };

  it("orders by interest, affinity and interactions rather than raw reach", () => {
    const list = rank(
      [
        cand("viral", "a", { trending: 1, engagement: 0.01 }),
        cand("similar", "b", { similarity: 0.9, sources: new Set(["vector"]) }),
        cand("friend", "c", { affinity: 4, followed: true }),
        cand("old", "d", { createdAt: NOW - 30 * 24 * HOUR, trending: 0.5 }),
      ],
      opts,
    );
    expect(list.map((i) => i.id)).toEqual(["friend", "similar", "viral", "old"]);
    expect(list.find((i) => i.id === "similar")?.src).toBe("vector");
  });

  it("gives Blue tier priority placement among otherwise equal items", () => {
    const list = rank([cand("x", "a"), cand("y", "b", { priority: true })], opts);
    expect(list[0]!.id).toBe("y");
  });

  it("caps and spreads items per author", () => {
    const list = rank(
      [cand("a1", "a", { trending: 1 }), cand("a2", "a", { trending: 0.99 }), cand("a3", "a", { trending: 0.98 }), cand("b1", "b", { trending: 0.7 })],
      opts,
    );
    // a2 is halved by the penalty and falls behind b1; a3 is over the cap of 2.
    expect(list.map((i) => i.id)).toEqual(["a1", "b1", "a2"]);
  });

  it("puts promoted items in fixed slots only", () => {
    const organic: ListItem[] = Array.from({ length: 6 }, (_, i) => ({ id: `o${i}`, a: "a", s: 1, src: "trending" }));
    const out = withPromoted(organic, [{ id: "ad", a: "x", s: 0, src: "promoted" }], 3);
    expect(out.map((i) => i.id)).toEqual(["o0", "o1", "ad", "o2", "o3", "o4", "o5"]);
  });

  it("tags languages by script", () => {
    expect(languageOf("hello world #cats")).toBe("en");
    expect(languageOf("\u4eca\u5929\u5929\u6c14\u5f88\u597d")).toBe("zh");
    expect(languageOf("\u3053\u3093\u306b\u3061\u306f\u4e16\u754c")).toBe("ja");
  });
});

describe("home For you", () => {
  it("recommends by interest: a like pulls in similar posts from accounts the viewer does not follow", async () => {
    const liked = post("cats", "my cat sleeps on the keyboard #cats", { ageH: 2 });
    const similar = post("dogs", "a cat and a keyboard, again #cats", { ageH: 3 });
    const unrelated = post("news", "markets close higher on rate hopes", { ageH: 1, score: 5, likes: 10, views: 100 });
    await indexAll();
    expect(vectors.items.get(`p:${similar}`)?.metadata).toMatchObject({ kind: "post", nsfw: false, author: "dogs", lang: "en" });

    await signal("viewer", "like", "post", liked);
    const page = await feedIds("viewer");
    const ids = page.items.map((p) => p.id);
    expect(ids.indexOf(similar)).toBeLessThan(ids.indexOf(unrelated));
    expect(vectors.queries).toBe(1);
    expect(impressions[0]).toEqual(["interaction", "like", liked, "cats"]);
    expect(impressions[1]).toEqual(["impression", "post", ids[0], expect.any(String), expect.any(String)]);
  });

  it("does not serve an item twice: pages continue the cached list, and a refill leaves out what was served", async () => {
    for (let i = 0; i < 6; i++) post(["cats", "dogs", "news"][i % 3]!, `post number ${i}`, { score: 10 - i });
    const first = await feedIds("viewer", undefined, 2);
    const second = await feedIds("viewer", first.next!, 2);
    expect(second.items.map((p) => p.id)).not.toContain(first.items[0]!.id);
    // After the cache window a new visit ranks a new list without anything served so far.
    const later = await feedIds("viewer", undefined, 50, NOW + 10 * 60_000);
    const served = new Set([...first.items, ...second.items].map((p) => p.id));
    expect(later.items).toHaveLength(2);
    expect(later.items.every((p) => !served.has(p.id))).toBe(true);
    // Past the end of the list: nothing left to recommend.
    const end = await feedIds("viewer", later.next!, 50, NOW + 10 * 60_000);
    expect(end).toEqual({ items: [], next: null });
  });

  it("caps the items per author in one list", async () => {
    for (let i = 0; i < 8; i++) post("spam", `spam ${i}`, { score: 100 - i, likes: 50 });
    post("news", "one news item", { score: 1 });
    const page = await feedIds("viewer");
    expect(authorsOf(page).filter((a) => a === "spam")).toHaveLength(3);
    expect(authorsOf(page)).toContain("news");
  });

  it("respects blocks, mutes, private accounts and the viewer's NSFW setting", async () => {
    env.core.prepare("INSERT INTO blocks (account_id, target_id, kind, created_at) VALUES ('blocker', 'viewer', 'block', 0), ('viewer', 'muted', 'mute', 0)").run();
    post("blocker", "you cannot see me", { score: 9 });
    post("muted", "muted voice", { score: 8 });
    post("hidden", "private thoughts", { score: 7 });
    const nsfw = post("cats", "spicy cat", { score: 6, nsfw: true });
    post("news", "public news", { score: 5 });
    expect(authorsOf(await feedIds("viewer"))).toEqual(["news"]);
    expect((await feedIds("teen")).items.map((p) => p.id)).not.toContain(nsfw);
    expect((await feedIds("adult")).items.map((p) => p.id)).toContain(nsfw);
  });

  it("leaves out posts in topics the viewer is not interested in, and ranks Characters lower for viewers who prefer people", async () => {
    env.core.prepare("UPDATE accounts SET kind = 'character' WHERE id = 'cats'").run();
    env.core.prepare("INSERT INTO characters (account_id, review_status, created_at, updated_at) VALUES ('cats', 'approved', 0, 0)").run();
    post("cats", "a cat", { score: 9 });
    post("dogs", "a dog", { score: 5 });
    const golf = post("news", "the open #Golf", { score: 7 });
    expect(authorsOf(await feedIds("viewer"))).toEqual(["cats", "news", "dogs"]);
    env.core.prepare(`UPDATE accounts SET prefer_humans = 1, not_interested_topics = '["golf"]' WHERE id = 'adult'`).run();
    const page = await feedIds("adult");
    expect(page.items.map((p) => p.id)).not.toContain(golf);
    expect(authorsOf(page)).toEqual(["dogs", "cats"]);
  });

  it("keeps boosted posts out of the organic ranking and shows them in labeled promoted slots", async () => {
    env.config["recommend.promoted_every"] = 3;
    const boosted = post("blue", "buy my thing", { score: 1000, likes: 500, views: 600, boostUntil: NOW + HOUR });
    for (let i = 0; i < 5; i++) post(["cats", "dogs", "news"][i % 3]!, `organic ${i}`, { score: 10 - i });
    const page = await feedIds("viewer");
    const ids = page.items.map((p) => p.id);
    expect(ids.filter((id) => id === boosted)).toHaveLength(1);
    expect(ids.indexOf(boosted)).toBe(2);
    expect(page.items[2]!.boosted).toBe(true);
    expect(impressions.find((b) => b[2] === boosted)?.[4]).toBe("promoted");
  });

  it("falls back to trending plus affinity without the index, and to plain trending without the store", async () => {
    const friend = post("cats", "from a friend", { score: 0, ageH: 2 });
    const top = post("news", "top story", { score: 50 });
    const boosted = post("dogs", "paid", { score: 99, boostUntil: NOW + HOUR });
    const spicy = post("dogs", "nsfw", { score: 98, nsfw: true });
    await signal("viewer", "visit", "account", "cats");
    await signal("viewer", "visit", "account", "cats");

    const noIndex = await feedIds("viewer", undefined, 50, NOW, { store: true });
    expect(noIndex.items.map((p) => p.id)).toEqual([friend, top]);
    expect(vectors.queries).toBe(0);

    const plain = await forYou(ctx(null, NOW, {}), undefined, 50);
    // Signed out: NSFW is shown too (user decision 2026-12-16)
    expect(plain.items.map((p) => p.id)).toEqual([spicy, top, friend]);
    expect(plain.items.map((p) => p.id)).not.toContain(boosted);
  });

  it("brings in followed accounts' recent posts from the UserHub timeline", async () => {
    post("news", "trending", { score: 50 });
    const followed = post("cats", "followed but quiet", { score: 0, ageH: 5 });
    timelines.set("viewer", [{ id: followed, authorId: "cats", createdAt: NOW - 5 * HOUR }]);
    const page = await feedIds("viewer", undefined, 50, NOW, { store: true });
    expect(page.items[0]!.id).toBe(followed);
  });
});

describe("indexing and signals", () => {
  it("drops the vector when a post is removed, and ignores interactions with one's own posts", async () => {
    const id = post("cats", "a post");
    await indexItem(ctx(null), "post", id);
    expect(vectors.items.has(`p:${id}`)).toBe(true);
    env.content.prepare("UPDATE posts SET status = 'removed' WHERE id = ?").run(id);
    await indexItem(ctx(null), "post", id);
    expect(vectors.items.has(`p:${id}`)).toBe(false);

    const own = post("viewer", "my own post");
    await signal("viewer", "like", "post", own);
    const r = await store.read("viewer", "post", { listId: null, offset: 0, limit: 1, maxAgeMs: 1, seenTtlMs: 1, affinityHalfLifeMs: 1, affinityLimit: 10, since: 0, now: NOW });
    expect(r).toEqual({ miss: { interest: null, avoid: null, affinity: [], seen: [], hiddenAuthors: [], followed: [] } });
  });

  it("decays affinity with time", async () => {
    await signal("viewer", "follow", "account", "cats", NOW - 60 * 24 * HOUR);
    await signal("viewer", "visit", "account", "dogs", NOW);
    const r = await store.read("viewer", "post", { listId: null, offset: 0, limit: 1, maxAgeMs: 1, seenTtlMs: 1, affinityHalfLifeMs: 21 * 24 * HOUR, affinityLimit: 10, since: 0, now: NOW });
    const aff = "miss" in r ? r.miss.affinity : [];
    expect(aff.map((a) => a.id)).toEqual(["dogs", "cats"]);
  });
});

describe("not interested", () => {
  it("drops the post from the next page and ranks similar posts and its author lower", async () => {
    const disliked = post("cats", "crypto giveaway crypto coins giveaway", { score: 30 });
    const similar = post("dogs", "crypto coins giveaway tonight", { score: 20 });
    const sameAuthor = post("cats", "garden tomatoes ripening", { score: 15 });
    const other = post("news", "rain expected over the weekend", { score: 10 });
    await indexAll();
    const first = await feedIds("viewer", undefined, 1);
    expect(first.items.map((p) => p.id)).toEqual([disliked]);
    // Another viewer's list shows the order without the signal.
    expect((await feedIds("adult")).items.map((p) => p.id)).toEqual([disliked, similar, other, sameAuthor]);

    env.jobs.length = 0;
    await notInterested(ctx("viewer"), "viewer", disliked);
    expect(env.jobs).toEqual([{ type: "recommend.signal", accountId: "viewer", signal: "not_interested", subject: "post", id: disliked }]);
    await signal("viewer", "not_interested", "post", disliked);

    // The cached list is dropped, so the next page is ranked again: the post is gone, the similar one sinks below
    // unrelated posts, and the author's other post falls behind the unrelated one.
    const next = await feedIds("viewer", first.next!);
    expect(next.items.map((p) => p.id)).toEqual([other, sameAuthor, similar]);
    // Much later it still stays out, though the served window has passed.
    const later = await feedIds("viewer", undefined, 50, NOW + 7 * 24 * HOUR);
    expect(later.items.map((p) => p.id)).not.toContain(disliked);
  });
});

describe("drama For you", () => {
  function series(id: string, lead: string, title: string, o: { score?: number; nsfw?: boolean } = {}) {
    env.content
      .prepare("INSERT INTO series (id, lead_id, owner_id, title, synopsis, nsfw, episodes, score, created_at, updated_at) VALUES (?, ?, ?, ?, '', ?, 1, ?, 0, 0)")
      .run(id, lead, lead, title, o.nsfw ? 1 : 0, o.score ?? 0);
    env.content.prepare("INSERT INTO episodes (id, series_id, idx, source_key, status, created_at) VALUES (?, ?, 1, 'k', 'published', 0)").run(`e-${id}`, id);
  }

  it("ranks series by the viewer's interests and hides private leads", async () => {
    series("s1", "news", "office romance in the city", { score: 10 });
    series("s2", "cats", "space pirates and their cat", { score: 1 });
    series("s3", "hidden", "a hidden series", { score: 100 });
    for (const id of ["s1", "s2", "s3"]) await indexItem(ctx(null), "series", id);
    const liked = post("dogs", "space pirates with a cat are the best");
    await indexAll();
    await signal("viewer", "like", "post", liked);
    const page = await dramaForYou(ctx("viewer"), undefined, 10);
    expect(page.items.map((i) => i.series.id)).toEqual(["s2", "s1"]);
  });
});
