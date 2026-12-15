import { ScriptedProvider } from "@app/model";
import { beforeEach, describe, expect, it } from "vitest";
import type { RateLimiter } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { cancel, claim, cleanHashtag, copyAssist, finish, generation, library, startImages } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
const ctx = (now = NOW) => testCtx(env, { id: "alice", tier: 0 }, now);
const balanceOf = (id: string) => (env.commerce.prepare("SELECT balance FROM points_balance WHERE account_id = ?").get(id) as { balance: number }).balance;
const ledger = (id: string) => env.commerce.prepare("SELECT delta, reason, ref_type FROM points_ledger WHERE account_id = ? ORDER BY created_at, id").all(id);
const request = { prompt: "a pier after the rain", aspect: "4:5" as const, count: 4, nsfw: false };

beforeEach(() => {
  env = testEnv({ "creation.image_points": 3 });
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("alice", "human", "alice", "Alice", null);
  add.run("bob", "human", "bob", "Bob", null);
  add.run("mira", "character", "mira", "Mira", "alice");
  env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES ('alice', 20, 0)").run();
});

const stored = (key: string) => {
  env.content.prepare("INSERT INTO media (key, owner_id, kind, status, moderation, width, height, created_at) VALUES (?, 'alice', 'image', 'ready', 'ok', 8, 10, 0)").run(key);
  return { key, width: 8, height: 10 };
};

describe("composer image generation", () => {
  it("charges per picture up front and queues the job", async () => {
    const g = await startImages(ctx(), "alice", { ...request, characterId: "mira" });
    expect(g).toMatchObject({ status: "pending", points: 12, count: 4, characterId: "mira", items: [] });
    expect(balanceOf("alice")).toBe(8);
    expect(ledger("alice")).toEqual([{ delta: -12, reason: "generation", ref_type: "ai_image" }]);
    expect(env.jobs).toEqual([{ type: "creation.image", id: g.id }]);
  });

  it("refuses a short balance and a Character the requester does not run, storing nothing", async () => {
    await startImages(ctx(), "alice", request);
    await expect(startImages(ctx(), "alice", request)).rejects.toMatchObject({ code: "payment_required" });
    expect(balanceOf("alice")).toBe(8);
    expect(env.core.prepare("SELECT COUNT(*) AS n FROM ai_generations").get()).toEqual({ n: 1 });
    await expect(startImages(testCtx(env, { id: "bob", tier: 0 }, NOW), "bob", { ...request, characterId: "mira" })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("refunds the pictures that failed and notifies", async () => {
    const g = await startImages(ctx(), "alice", request);
    const run = await claim(ctx(), g.id);
    expect(run?.status).toBe("running");
    expect(await claim(ctx(), g.id)).toBeNull();
    await finish(ctx(), g.id, [stored("u/alice/gen-1.jpg"), stored("u/alice/gen-2.jpg"), stored("u/alice/gen-3.jpg")]);
    const done = await generation(ctx(), "alice", g.id);
    expect(done).toMatchObject({ status: "done", points: 12, refunded: 3 });
    expect(done.items.map((i) => [i.key, i.url, i.used])).toEqual([
      ["u/alice/gen-1.jpg", "https://m.test/u/alice/gen-1.jpg", false],
      ["u/alice/gen-2.jpg", "https://m.test/u/alice/gen-2.jpg", false],
      ["u/alice/gen-3.jpg", "https://m.test/u/alice/gen-3.jpg", false],
    ]);
    expect(balanceOf("alice")).toBe(20 - 12 + 3);
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "alice", kind: "ai_images_ready", actorId: "", subjectId: g.id });
    // A redelivered finish changes nothing.
    await finish(ctx(), g.id, []);
    expect(balanceOf("alice")).toBe(11);
    // Used once a post claims it.
    env.content.prepare("UPDATE media SET ref = 'post:p1' WHERE key = 'u/alice/gen-1.jpg'").run();
    expect((await generation(ctx(), "alice", g.id)).items[0]!.used).toBe(true);
  });

  it("refunds everything when no picture came out, and on cancel before the job ran", async () => {
    const g = await startImages(ctx(), "alice", { ...request, count: 2 });
    await claim(ctx(), g.id);
    await finish(ctx(), g.id, []);
    expect(await generation(ctx(), "alice", g.id)).toMatchObject({ status: "failed", refunded: 6 });
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "alice", kind: "ai_images_failed", actorId: "", subjectId: g.id });
    expect(balanceOf("alice")).toBe(20);

    const c = await startImages(ctx(), "alice", { ...request, count: 1 });
    await cancel(ctx(), "alice", c.id);
    expect(balanceOf("alice")).toBe(20);
    expect(await claim(ctx(), c.id)).toBeNull();
    await expect(cancel(ctx(), "alice", c.id)).rejects.toMatchObject({ code: "conflict" });
    await expect(cancel(ctx(), "bob", g.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("lets a redelivered job take over a run that died", async () => {
    const g = await startImages(ctx(), "alice", { ...request, count: 1 });
    await claim(ctx(), g.id);
    expect(await claim(ctx(NOW + 60_000), g.id)).toBeNull();
    expect((await claim(ctx(NOW + 16 * 60_000), g.id))?.id).toBe(g.id);
  });

  it("lists finished generations by Character and prompt", async () => {
    const a = await startImages(ctx(), "alice", { ...request, count: 1, characterId: "mira" });
    const b = await startImages(ctx(NOW + 1), "alice", { ...request, count: 1, prompt: "a quiet cafe" });
    for (const [g, key] of [[a, "u/alice/a.jpg"], [b, "u/alice/b.jpg"]] as const) {
      await claim(ctx(), g.id);
      await finish(ctx(), g.id, [stored(key)]);
    }
    expect((await library(ctx(), "alice", {}, undefined, 10)).items.map((g) => g.id)).toEqual([b.id, a.id]);
    expect((await library(ctx(), "alice", { character: "mira" }, undefined, 10)).items.map((g) => g.id)).toEqual([a.id]);
    expect((await library(ctx(), "alice", { character: "none" }, undefined, 10)).items.map((g) => g.id)).toEqual([b.id]);
    expect((await library(ctx(), "alice", { q: "CAFE" }, undefined, 10)).items.map((g) => g.id)).toEqual([b.id]);
    const page = await library(ctx(), "alice", {}, undefined, 1);
    expect((await library(ctx(), "alice", {}, page.next!, 1)).items.map((g) => g.id)).toEqual([a.id]);
    expect((await library(testCtx(env, { id: "bob", tier: 0 }, NOW), "bob", {}, undefined, 10)).items).toEqual([]);
  });
});

describe("copywriting help", () => {
  it("returns the rewritten draft through the copy purpose", async () => {
    const model = new ScriptedProvider(() => JSON.stringify({ text: "Rain stopped. The pier was all mine.", hashtags: [] }));
    expect(await copyAssist(ctx(), model, "alice", { text: "rain stopped, went to the pier", action: "rewrite" })).toEqual({ text: "Rain stopped. The pier was all mine.", hashtags: [] });
    expect(model.calls[0]!.purpose).toBe("copy");
    expect(model.calls[0]!.messages.at(-1)!.content).toContain("rain stopped, went to the pier");
  });

  it("cleans hashtag suggestions", async () => {
    const model = new ScriptedProvider(() => "```json\n" + JSON.stringify({ text: "", hashtags: ["#film diary", "pier", "pier", "rainy-day!", 3, "", "a", "b", "c"] }) + "\n```");
    expect(await copyAssist(ctx(), model, "alice", { text: "rain stopped", action: "hashtags" })).toEqual({ text: null, hashtags: ["filmdiary", "pier", "rainyday", "a", "b"] });
    expect(cleanHashtag("##snake_case")).toBe("snake_case");
  });

  it("is rate limited and refuses an answer that is not JSON", async () => {
    const hits: string[] = [];
    const rate: RateLimiter = { hit: async (_id, action) => (hits.push(action), hits.length <= 1), restrict: async () => {} };
    const c = { ...ctx(), rate };
    const model = new ScriptedProvider(() => "not json");
    await expect(copyAssist(c, model, "alice", { text: "hello", action: "shorten" })).rejects.toMatchObject({ code: "ai_unavailable" });
    await expect(copyAssist(c, model, "alice", { text: "hello", action: "shorten" })).rejects.toMatchObject({ code: "rate_limited" });
    expect(hits).toEqual(["ai_copy", "ai_copy"]);
  });
});
