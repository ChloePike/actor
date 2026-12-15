import type { GeoPlace, Geocoder } from "@app/core";
import { beforeEach, describe, expect, it } from "vitest";
import type { RateLimiter } from "../moderation/index.ts";
import * as posts from "../posts/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { search } from "./index.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
let env: TestEnv;
let calls: string[];
let hits: string[];

const berlin: GeoPlace = { id: "R62422", name: "Berlin", detail: "Germany", lat: 52.51, lng: 13.38 };
const fake: Geocoder = { search: async (q) => (calls.push(q), [berlin]) };
const rate: RateLimiter = { hit: async (_a, action) => (hits.push(action), true), restrict: async () => {} };
const ctx = (now = NOW) => ({ ...testCtx(env, { id: "alice", tier: 0 }, now), rate });

beforeEach(() => {
  env = testEnv({ "geo.provider": "photon" });
  calls = [];
  hits = [];
  env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, status, created_at, updated_at) VALUES ('alice', 'human', 'alice', 'Alice', 'active', 0, 0)").run();
});

describe("place search", () => {
  it("answers repeats from the cache and only counts provider calls against the limit", async () => {
    expect(await search(ctx(), "alice", "Berlin", "en", () => fake)).toEqual([berlin]);
    expect(await search(ctx(NOW + HOUR), "alice", "  berlin ", "en-GB", () => fake)).toEqual([berlin]);
    expect(calls).toEqual(["berlin"]);
    expect(hits).toEqual(["geo_search"]);
    // Expired: asked again, and the stale row is replaced
    await search(ctx(NOW + 7 * HOUR), "alice", "berlin", "en", () => fake);
    expect(calls).toHaveLength(2);
    expect(env.content.prepare("SELECT COUNT(*) AS n FROM geo_cache").get()).toEqual({ n: 1 });
  });

  it("returns nothing while the provider is off", async () => {
    env.config["geo.provider"] = "off";
    expect(await search(ctx(), "alice", "berlin", "en", () => fake)).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("stores a picked place with its label only", async () => {
    const author = { authorId: "alice", media: [], nsfw: false };
    const picked = await posts.create(ctx(), "alice", { ...author, text: "a", location: "Berlin", place: berlin });
    const bare = await posts.create(ctx(), "alice", { ...author, text: "b", place: berlin });
    const [a, b] = await posts.hydrate(ctx(), [picked, bare]);
    expect([a!.location, a!.place]).toEqual(["Berlin", { id: "R62422", lat: 52.51, lng: 13.38 }]);
    expect([b!.location, b!.place]).toEqual([null, null]);
  });
});
