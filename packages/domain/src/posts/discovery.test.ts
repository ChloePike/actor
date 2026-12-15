import { beforeEach, describe, expect, it } from "vitest";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import * as drama from "../drama/index.ts";
import * as graph from "../graph/index.ts";
import { applySignal, buildList, settings, stopRecommending } from "../recommend/index.ts";
import { testCtx, testEnv, testRecommendStore, type TestEnv } from "../testing/index.ts";
import * as topics from "../topics/index.ts";
import * as posts from "./index.ts";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
let env: TestEnv;
const as = (id: string | null, now = NOW): Ctx => testCtx(env, id ? { id, tier: 0 } : null, now);
// Post ids are time-ordered, so each post is created a moment after the last.
let clock = NOW;
const text = (authorId: string, t: string, replyTo?: string) => posts.create(as(authorId, ++clock), authorId, { authorId, text: t, media: [], nsfw: false, replyTo });

beforeEach(() => {
  env = testEnv();
  clock = NOW;
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, is_private, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  for (const id of ["ann", "bo", "cy", "dee"]) add.run(id, "human", id, id.toUpperCase(), 0);
  add.run("priv", "human", "priv", "Priv", 1);
  add.run("mira", "character", "mira", "Mira", 0);
});

describe("post page threads", () => {
  it("nests the first replies under each reply", async () => {
    const root = await text("ann", "root");
    const a = await text("bo", "first", root);
    const b = await text("cy", "second", root);
    const a1 = await text("ann", "answer 1", a);
    const a2 = await text("cy", "answer 2", a);
    await text("dee", "answer 3", a);
    const page = await posts.replies(as("dee"), root, undefined, 10, { thread: true });
    expect(page.items.map((p) => [p.id, (p.thread ?? []).map((n) => n.id)])).toEqual([[a, [a1, a2]], [b, []]]);
    expect((await posts.replies(as("dee"), root, undefined, 10)).items[0]!.thread).toBeUndefined();
  });
});

describe("Explore Nearby", () => {
  it("lists recent public posts with a place inside the box, newest first", async () => {
    const near = await text("ann", "by the harbour");
    const far = await text("bo", "far away");
    const old = await text("cy", "long ago");
    const none = await text("dee", "no place");
    const place = env.content.prepare("UPDATE posts SET lat = ?, lng = ? WHERE id = ?");
    place.run(31.23, 121.47, near);
    place.run(39.9, 116.4, far);
    place.run(31.24, 121.48, old);
    void none;
    const later = as("dee", NOW + 40 * DAY);
    expect((await posts.nearby(as("dee"), 31.2, 121.5, undefined, 10)).items.map((p) => p.id)).toEqual([old, near]);
    expect((await posts.nearby(later, 31.2, 121.5, undefined, 10)).items).toEqual([]);
    const first = await posts.nearby(as("dee"), 31.2, 121.5, undefined, 1);
    expect((await posts.nearby(as("dee"), 31.2, 121.5, first.next!, 1)).items.map((p) => p.id)).toEqual([near]);
  });
});

describe("post notifications (profile bell)", () => {
  it("notifies subscribers in the post's audience, except accounts the author blocked", async () => {
    for (const id of ["bo", "cy", "dee"]) await graph.subscribe(as(id), id, "ann", true);
    await graph.block(as("ann"), "ann", "dee", "block");
    expect(await graph.subscribed(as("bo"), "bo", "ann")).toBe(true);
    env.jobs.length = 0;
    const id = await text("ann", "hello");
    expect(env.jobs).toContainEqual({ type: "notify.subscribers", postId: id, authorId: "ann" });
    expect(await graph.subscribersPage(as(null), "ann", false, null, 10)).toEqual(["bo", "cy"]);
    await graph.follow(as("cy"), "cy", "ann");
    expect(await graph.subscribersPage(as(null), "ann", true, null, 10)).toEqual(["cy"]);
    expect(await graph.subscribersPage(as(null), "ann", false, "bo", 10)).toEqual(["cy"]);
    await graph.subscribe(as("bo"), "bo", "ann", false);
    expect(await graph.subscribed(as("bo"), "bo", "ann")).toBe(false);
  });

  it("refuses a private account the subscriber may not see, and oneself", async () => {
    await expect(graph.subscribe(as("bo"), "bo", "priv", true)).rejects.toMatchObject({ code: "private_account" });
    await expect(graph.subscribe(as("bo"), "bo", "bo", true)).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("topic follows", () => {
  it("counts followers across follows, unfollows and onboarding picks", async () => {
    await topics.follow(as("bo"), "bo", "Film", true);
    await topics.follow(as("bo"), "bo", "film", true);
    await topics.follow(as("cy"), "cy", "film", true);
    expect(await topics.topic(as("bo"), "film")).toMatchObject({ followers: 2, following: true });
    expect(await topics.topic(as("dee"), "film")).toMatchObject({ followers: 2, following: false });
    await accounts.setInterests(as("cy"), "cy", ["clouds"]);
    expect(await topics.topic(as(null), "film")).toMatchObject({ followers: 1, following: false });
    expect(await topics.topic(as(null), "clouds")).toMatchObject({ followers: 1 });
    await topics.follow(as("bo"), "bo", "film", false);
    await topics.follow(as("bo"), "bo", "film", false);
    expect(await topics.topic(as(null), "film")).toMatchObject({ followers: 0 });
    // bo and cy following film, cy picking clouds
    expect(env.jobs.filter((j) => j.type === "recommend.signal").length).toBe(3);
  });

  it("feeds recent posts of followed topics into For you as the topic source", async () => {
    const id = await text("bo", "shot on film #film");
    await topics.indexPost(as(null), id, "shot on film #film");
    await topics.follow(as("dee"), "dee", "film", true);
    const s = await settings(as("dee"));
    const list = await buildList(as("dee"), "dee", "post", { interest: null, avoid: null, affinity: [], seen: [], hiddenAuthors: [] }, { ...s, trendingK: 0, exploreCount: 0 });
    expect(list.map((i) => [i.id, i.src])).toEqual([[id, "topic"]]);
  });
});

describe("stop recommending an account", () => {
  it("leaves the author out of the For you candidates", async () => {
    const store = testRecommendStore();
    const ctx = (id: string) => ({ ...as(id), recommend: { store } }) as Ctx;
    const theirs = await text("bo", "a post");
    const other = await text("cy", "another post");
    env.content.prepare("UPDATE posts SET score = 1").run();
    await stopRecommending(ctx("dee"), "dee", "bo");
    const job = env.jobs.at(-1)!;
    expect(job).toEqual({ type: "recommend.signal", accountId: "dee", signal: "not_interested", subject: "account", id: "bo" });
    await applySignal(ctx("dee"), job as Extract<typeof job, { type: "recommend.signal" }>);
    const profile = store.state("dee").read("post", { listId: null, offset: 0, limit: 10, maxAgeMs: 0, seenTtlMs: DAY, affinityHalfLifeMs: DAY, affinityLimit: 10, since: 0, now: NOW });
    expect("miss" in profile && profile.miss.hiddenAuthors).toEqual(["bo"]);
    const s = await settings(ctx("dee"));
    const list = await buildList(ctx("dee"), "dee", "post", "miss" in profile ? profile.miss : (null as never), { ...s, exploreCount: 0 });
    expect(list.map((i) => i.id)).toEqual([other]);
    void theirs;
    await expect(stopRecommending(ctx("dee"), "dee", "dee")).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("profile acting in", () => {
  it("lists a Character's live series as lead or cast, newest update first", async () => {
    const add = env.content.prepare("INSERT INTO series (id, lead_id, owner_id, title, status, episodes, last_episode_at, created_at, updated_at) VALUES (?, ?, 'ann', ?, ?, ?, ?, 0, 0)");
    add.run("s1", "mira", "Lead show", "ongoing", 18, NOW - DAY);
    add.run("s2", "bo", "Cameo", "completed", 12, NOW - 30 * DAY);
    add.run("s3", "mira", "Draft", "draft", 0, null);
    env.content.prepare("INSERT INTO series_cast (series_id, character_id, role) VALUES ('s1', 'mira', 'lead'), ('s2', 'mira', 'supporting')").run();
    const r = await drama.actingIn(as("dee"), "mira", 10);
    expect(r.total).toBe(2);
    expect(r.items.map((i) => [i.series.id, i.role, i.completed, i.updated])).toEqual([["s1", "lead", false, true], ["s2", "cast", true, false]]);
  });
});
