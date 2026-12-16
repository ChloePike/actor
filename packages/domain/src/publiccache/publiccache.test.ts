import type { PublicCache } from "@app/core";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { exploreCharacters, postPage, profileSnapshot, refreshLists, refreshPost, refreshProfile, refreshScope } from "./index.ts";

let env: TestEnv;
let store: Map<string, unknown>;
let puts: string[];
const cache: PublicCache = {
  get: async <T>(k: string) => (store.get(k) as T | undefined) ?? null,
  put: async (k, v) => void (puts.push(k), store.set(k, JSON.parse(JSON.stringify(v)))),
  delete: async (k) => void store.delete(k),
};
const ctx = (viewer: string | null): Ctx => ({ ...testCtx(env, viewer ? { id: viewer, tier: 0 } : null, 1_000_000), publicCache: cache });

beforeEach(() => {
  env = testEnv();
  store = new Map();
  puts = [];
  env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, followers, created_at, updated_at) VALUES ('mira', 'character', 'mira', 'Mira', 100, 0, 0)").run();
  env.core.prepare("INSERT INTO characters (account_id, review_status, created_at, updated_at) VALUES ('mira', 'approved', 0, 0)").run();
  env.content
    .prepare("INSERT INTO posts (id, author_id, kind, text, status, visibility, created_at, updated_at) VALUES ('p1', 'mira', 'post', 'hello', 'published', 'public', 1, 1)")
    .run();
});

describe("public snapshots", () => {
  it("serves the first signed-out page from the snapshot and never writes on a miss", async () => {
    const miss = await exploreCharacters(ctx(null), undefined, 20);
    expect(miss.items.map((a) => a.id)).toEqual(["mira"]);
    expect(puts).toEqual([]);
    store.set("v1:list:characters", { items: [], next: null });
    expect(await exploreCharacters(ctx(null), undefined, 20)).toEqual({ items: [], next: null });
  });

  it("reads D1 for signed-in viewers, cursor pages and other sizes", async () => {
    store.set("v1:list:characters", { items: [], next: null });
    expect((await exploreCharacters(ctx("someone"), undefined, 20)).items).toHaveLength(1);
    expect((await exploreCharacters(ctx(null), undefined, 5)).items).toHaveLength(1);
  });

  it("writes a post page and drops it once the post is removed", async () => {
    await refreshPost(ctx(null), "p1");
    expect((await postPage(ctx(null), "p1")).text).toBe("hello");
    expect(store.has("v1:post:p1")).toBe(true);
    env.content.prepare("UPDATE posts SET status = 'removed' WHERE id = 'p1'").run();
    await refreshPost(ctx(null), "p1");
    expect(store.has("v1:post:p1")).toBe(false);
  });

  it("keeps a profile under its username, moves it on rename and ignores signed-in readers", async () => {
    await refreshProfile(ctx(null), "mira");
    expect((await profileSnapshot(ctx(null), "Mira"))?.username).toBe("mira");
    expect(await profileSnapshot(ctx("someone"), "mira")).toBeNull();
    env.core.prepare("UPDATE accounts SET username = 'mira2' WHERE id = 'mira'").run();
    await refreshProfile(ctx(null), "mira", "mira");
    expect(await profileSnapshot(ctx(null), "mira")).toBeNull();
    expect((await profileSnapshot(ctx(null), "mira2"))?.username).toBe("mira2");
  });

  it("the cron writes each list once and the posts and profiles they show", async () => {
    await refreshLists(ctx(null), ["en"]);
    expect(new Set(puts).size).toBe(puts.length);
    expect(store.has("v1:list:characters")).toBe(true);
    expect(store.has("v1:list:sections:en")).toBe(true);
    expect(store.has("v1:profile:mira")).toBe(true);
  });

  it("rebuilds only the keys of one console edit", async () => {
    await refreshScope(ctx(null), "copy", ["en", "zh-CN"]);
    expect(puts.sort()).toEqual(["v1:list:copy:en", "v1:list:copy:zh-CN"]);
    puts = [];
    await refreshScope(ctx(null), "featured", ["en"]);
    expect(puts).toContain("v1:list:featured:explore");
    expect(puts).toContain("v1:list:sections:en");
    expect(puts).not.toContain("v1:list:copy:en");
  });
});
