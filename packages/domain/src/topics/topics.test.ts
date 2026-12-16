import { newId } from "@app/core";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { adminList, extractHashtags, indexPost, latestPosts, refreshScores, search, setBlocked, setCuration, topAuthors, topic, topPosts, trending } from "./index.ts";

describe("extractHashtags", () => {
  it("finds tags after whitespace or punctuation and keeps the first spelling", () => {
    expect(extractHashtags("#FilmDiary shot today (#filmdiary) #clouds_today")).toEqual(["FilmDiary", "clouds_today"]);
  });
  it("ignores numbers, anchors in words and HTML entities", () => {
    expect(extractHashtags("issue #42, mail a#b, &#39; ok")).toEqual([]);
  });
  it("accepts non-Latin letters", () => {
    expect(extractHashtags("été #café #фильм")).toEqual(["café", "фильм"]);
  });
});

describe("topic Top tab and blocking", () => {
  const HOUR = 3_600_000;
  const NOW = 1_800_000_000_000;
  // Post IDs are time-ordered: these sort above the score cron's window floor.
  const id = (n: string) => `${newId(NOW - HOUR).slice(0, 10)}${n}`;
  let env: TestEnv;
  const ctx = (now = NOW): Ctx => testCtx(env, null, now);

  function post(id: string, score: number) {
    env.content.prepare("INSERT INTO posts (id, author_id, text, score, created_at, updated_at) VALUES (?, 'a', '#film', ?, ?, ?)").run(id, score, NOW, NOW);
  }

  beforeEach(async () => {
    env = testEnv();
    env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('a', 'human', 'a', 'A', 0, 0)").run();
    for (const [n, score] of [["a", 10], ["b", 30], ["c", 20]] as const) {
      post(id(n), score);
      await indexPost(ctx(), id(n), "#film");
    }
  });

  it("orders a topic's posts by score once the cron synced them, with a cursor", async () => {
    await refreshScores(ctx());
    const first = await topPosts(ctx(), "FILM", undefined, 2);
    expect(first.items.map((p) => p.id)).toEqual([id("b"), id("c")]);
    const second = await topPosts(ctx(), "film", first.next!, 2);
    expect(second.items.map((p) => p.id)).toEqual([id("a")]);
    expect(second.next).toBeNull();
  });

  it("blocks a topic out of trending and its page, and unblocks it", async () => {
    await refreshScores(ctx());
    expect((await trending(ctx(), undefined, 10)).items.map((t) => t.tag)).toEqual(["film"]);
    const blocked = await setBlocked(ctx(), "Film", true);
    expect(blocked).toMatchObject({ tag: "film", posts: 3, score: 0, blockedAt: NOW });
    expect((await trending(ctx(), undefined, 10)).items).toEqual([]);
    await refreshScores(ctx());
    expect((await trending(ctx(), undefined, 10)).items).toEqual([]);
    await expect(topic(ctx(), "film")).rejects.toMatchObject({ code: "not_found" });
    await expect(latestPosts(ctx(), "film", undefined, 10)).rejects.toMatchObject({ code: "not_found" });
    await expect(topPosts(ctx(), "film", undefined, 10)).rejects.toMatchObject({ code: "not_found" });
    expect((await adminList(ctx(), "blocked", "", undefined, 10)).items.map((t) => t.tag)).toEqual(["film"]);
    expect((await adminList(ctx(), "trending", "#fi", undefined, 10)).items.map((t) => t.tag)).toEqual(["film"]);

    await setBlocked(ctx(), "film", false);
    await refreshScores(ctx());
    expect((await trending(ctx(), undefined, 10)).items.map((t) => t.tag)).toEqual(["film"]);
    expect((await adminList(ctx(), "blocked", "", undefined, 10)).items).toEqual([]);
  });

  it("puts recommended topics first in trending, once, and marks official ones", async () => {
    await refreshScores(ctx());
    const made = await setCuration(ctx(), "Diary", { recommended: true, official: true });
    expect(made).toMatchObject({ tag: "Diary", posts: 0, recommendedAt: NOW, official: true, followers: 0, week: 0 });
    expect((await trending(ctx(), undefined, 10)).items.map((t) => t.tag)).toEqual(["Diary", "film"]);
    expect((await topic(ctx(), "diary")).official).toBe(true);
    expect((await adminList(ctx(), "official", "", undefined, 10)).items.map((t) => t.tag)).toEqual(["Diary"]);
    expect((await adminList(ctx(), "trending", "", undefined, 10)).items).toMatchObject([{ tag: "film", week: 3 }]);
    await setCuration(ctx(), "film", { recommended: true });
    const first = await trending(ctx(), undefined, 1);
    expect(first.items.map((t) => t.tag)).toEqual(["film", "Diary"]);
    expect(first.next).toBeNull();
    await setCuration(ctx(), "diary", { recommended: false });
    expect((await adminList(ctx(), "recommended", "", undefined, 10)).items.map((t) => t.tag)).toEqual(["film"]);
    expect((await adminList(ctx(), "official", "", undefined, 10)).items.map((t) => t.tag)).toEqual(["Diary"]);
  });

  it("can block a tag nobody used yet", async () => {
    await setBlocked(ctx(), "spam", true);
    await indexPost(ctx(), id("d"), "#spam");
    await refreshScores(ctx());
    expect((await trending(ctx(), undefined, 10)).items.map((t) => t.tag)).toEqual(["film"]);
    expect((await adminList(ctx(), "blocked", "", undefined, 10)).items).toMatchObject([{ tag: "spam", posts: 1 }]);
  });
});

describe("indexPost", () => {
  it("adds new hashtags and removes dropped ones when a post is edited", async () => {
    const env = testEnv();
    const ctx = testCtx(env, null, 3_600_000);
    const topicRows = () => env.content.prepare("SELECT tag, posts FROM topics ORDER BY tag").all();
    const postTags = () => env.content.prepare("SELECT tag FROM hashtags WHERE post_id = 'p1' ORDER BY tag").all().map((r) => (r as { tag: string }).tag);

    await indexPost(ctx, "p1", "#cats and #dogs");
    await indexPost(ctx, "p2", "#cats");
    await indexPost(ctx, "p1", "#cats and #dogs");
    expect(topicRows()).toEqual([{ tag: "cats", posts: 2 }, { tag: "dogs", posts: 1 }]);

    await indexPost(ctx, "p1", "#Cats and #birds");
    expect(postTags()).toEqual(["birds", "cats"]);
    expect(topicRows()).toEqual([{ tag: "birds", posts: 1 }, { tag: "cats", posts: 2 }, { tag: "dogs", posts: 0 }]);

    await indexPost(ctx, "p1", "");
    await indexPost(ctx, "p1", "");
    expect(postTags()).toEqual([]);
    expect(topicRows()).toEqual([{ tag: "birds", posts: 0 }, { tag: "cats", posts: 1 }, { tag: "dogs", posts: 0 }]);
  });
});

describe("topic search and authors", () => {
  let env: TestEnv;
  const ctx = (): Ctx => testCtx(env, null, 1_800_000_000_000);

  beforeEach(() => {
    env = testEnv();
    const add = env.content.prepare("INSERT INTO topics (tag, posts, last_post_at, blocked_at) VALUES (?, ?, 0, ?)");
    add.run("Film", 5, null);
    add.run("filmdiary", 9, null);
    add.run("films_banned", 50, 1);
    add.run("food", 3, null);
    const post = env.content.prepare("INSERT INTO posts (id, author_id, text, author_private, created_at, updated_at) VALUES (?, ?, '', ?, 0, 0)");
    const tag = env.content.prepare("INSERT INTO hashtags (tag, post_id, score) VALUES (?, ?, ?)");
    for (const [pid, author, priv, t, score] of [["p1", "a", 0, "Film", 3], ["p2", "b", 0, "Film", 2], ["p3", "b", 0, "food", 1], ["p4", "c", 1, "Film", 9]] as const) {
      post.run(pid, author, priv);
      tag.run(t, pid, score);
    }
  });

  it("matches tag prefixes case-insensitively, most posts first, without blocked tags", async () => {
    expect((await search(ctx(), "#fil", 10)).map((t) => t.tag)).toEqual(["filmdiary", "Film"]);
    expect(await search(ctx(), "  ", 10)).toEqual([]);
  });

  it("ranks authors by how many of the topics' top posts they wrote, leaving out private ones", async () => {
    expect(await topAuthors(ctx(), ["film", "food"], 10)).toEqual(["b", "a"]);
  });
});
