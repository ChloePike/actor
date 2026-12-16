import { ScriptedProvider } from "@app/model";
import { beforeEach, describe, expect, it } from "vitest";
import type { RateLimiter } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import * as posts from "../posts/index.ts";
import { cancel, claim, cleanHashtag, copyAssist, finish, generation, library, looks, polling, sources, startAvatar, startImages, startLook, startVideo, videoLost, videoStarted } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
const ctx = (now = NOW) => testCtx(env, { id: "alice", tier: 0 }, now);
const balanceOf = (id: string) => (env.commerce.prepare("SELECT balance FROM points_balance WHERE account_id = ?").get(id) as { balance: number }).balance;
const ledger = (id: string) => env.commerce.prepare("SELECT delta, reason, ref_type FROM points_ledger WHERE account_id = ? ORDER BY created_at, id").all(id);
const request = { prompt: "a pier after the rain", aspect: "4:5" as const, count: 4, nsfw: false };

beforeEach(() => {
  env = testEnv({ "creation.image_points": 3, "creation.video_points": 15, "character.generation_points": { image: 4 } });
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("alice", "human", "alice", "Alice", null);
  add.run("bob", "human", "bob", "Bob", null);
  add.run("mira", "character", "mira", "Mira", "alice");
  env.core.prepare("INSERT INTO characters (account_id, persona, review_status, nsfw, created_at, updated_at) VALUES ('mira', 'p', 'approved', 1, 0, 0)").run();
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

const scanned = (key: string, owner = "alice", moderation: string | null = "ok") =>
  env.content.prepare("INSERT INTO media (key, owner_id, kind, status, moderation, width, height, created_at) VALUES (?, ?, 'image', 'ready', ?, 8, 10, 0)").run(key, owner, moderation);
const storedVideo = (key: string) => {
  env.content.prepare("INSERT INTO media (key, owner_id, kind, status, moderation, width, height, duration_ms, created_at) VALUES (?, 'alice', 'video', 'ready', 'ok', 720, 1280, 5000, 0)").run(key);
  return { key, kind: "video" as const, width: 720, height: 1280, durationMs: 5000 };
};
const transcoded = (key: string) => env.content.prepare("UPDATE media SET hls_key = ? WHERE key = ?").run(key.replace(".mp4", "/hls/index.m3u8"), key);

describe("image-to-image", () => {
  it("starts from one of the requester's own pictures that is not blocked", async () => {
    scanned("u/alice/cat.jpg");
    scanned("u/alice/new.jpg", "alice", "blocked");
    scanned("u/bob/dog.jpg", "bob");
    const g = await startImages(ctx(), "alice", { ...request, count: 1, sourceKey: "u/alice/cat.jpg" });
    expect(g.source).toEqual({ key: "u/alice/cat.jpg", url: "https://m.test/u/alice/cat.jpg" });
    for (const sourceKey of ["u/alice/new.jpg", "u/bob/dog.jpg", "u/alice/missing.jpg"]) {
      await expect(startImages(ctx(), "alice", { ...request, count: 1, sourceKey })).rejects.toMatchObject({ code: "ai_source_invalid" });
    }
    expect(balanceOf("alice")).toBe(17);
    expect((await sources(ctx(), "alice", undefined, 10)).items.map((s) => s.key)).toEqual(["u/alice/cat.jpg"]);
  });
});

describe("composer video generation", () => {
  const video = { prompt: "waves on the pier", aspect: "9:16" as const, nsfw: false };

  it("charges up front, polls the provider and serves the video once transcoded", async () => {
    const g = await startVideo(ctx(), "alice", { ...video, characterId: "mira" });
    expect(g).toMatchObject({ kind: "video", status: "pending", points: 15, count: 1 });
    expect(balanceOf("alice")).toBe(5);
    expect(ledger("alice")).toEqual([{ delta: -15, reason: "generation", ref_type: "ai_video" }]);
    expect(env.jobs).toEqual([{ type: "creation.video", id: g.id, attempt: 0 }]);

    await claim(ctx(), g.id);
    expect(await polling(ctx(), g.id)).toBeNull();
    stored("u/alice/gen-frame.jpg");
    await videoStarted(ctx(), g.id, "vid_1", "u/alice/gen-frame.jpg");
    expect((await polling(ctx(), g.id))?.provider_job).toBe("vid_1");
    // Once the provider has it, a stale run is not started again; the poll jobs carry it.
    expect(await claim(ctx(NOW + 16 * 60_000), g.id)).toBeNull();

    await finish(ctx(), g.id, [storedVideo("u/alice/gen-v.mp4")]);
    const done = await generation(ctx(), "alice", g.id);
    expect(done).toMatchObject({ status: "done", refunded: 0 });
    expect(done.items[0]).toMatchObject({ kind: "video", ready: false, durationMs: 5000, posterUrl: "https://m.test/u/alice/gen-frame.jpg" });
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "alice", kind: "ai_video_ready", actorId: "", subjectId: g.id });
    transcoded("u/alice/gen-v.mp4");
    expect((await generation(ctx(), "alice", g.id)).items[0]).toMatchObject({ ready: true, posterUrl: "https://m.test/u/alice/gen-v/hls/poster.jpg" });
    expect((await library(ctx(), "alice", {}, undefined, 10)).items.map((x) => x.id)).toEqual([g.id]);
  });

  it("refunds everything when the video fails, and refuses a short balance", async () => {
    const g = await startVideo(ctx(), "alice", video);
    await claim(ctx(), g.id);
    await finish(ctx(), g.id, []);
    expect(await generation(ctx(), "alice", g.id)).toMatchObject({ status: "failed", refunded: 15 });
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "alice", kind: "ai_video_failed", actorId: "", subjectId: g.id });
    expect(balanceOf("alice")).toBe(20);
    await startVideo(ctx(), "alice", video);
    await expect(startVideo(ctx(), "alice", video)).rejects.toMatchObject({ code: "payment_required" });
    await expect(startVideo(testCtx(env, { id: "bob", tier: 0 }, NOW), "bob", { ...video, characterId: "mira" })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("refunds a finished video once its transcode failed for good, once", async () => {
    const g = await startVideo(ctx(), "alice", video);
    await claim(ctx(), g.id);
    await finish(ctx(), g.id, [storedVideo("u/alice/gen-lost.mp4")]);
    await videoLost(ctx(), "bob", "u/alice/gen-lost.mp4");
    expect(await generation(ctx(), "alice", g.id)).toMatchObject({ status: "done", refunded: 0 });
    await videoLost(ctx(), "alice", "u/alice/gen-lost.mp4");
    await videoLost(ctx(), "alice", "u/alice/gen-lost.mp4");
    expect(await generation(ctx(), "alice", g.id)).toMatchObject({ status: "failed", refunded: 15 });
    expect(balanceOf("alice")).toBe(20);
    expect(env.jobs.filter((j) => j.type === "notify" && j.kind === "ai_video_failed")).toHaveLength(1);
  });

  it("goes into a post alone, once transcoded", async () => {
    const g = await startVideo(ctx(), "alice", video);
    await claim(ctx(), g.id);
    const v = storedVideo("u/alice/gen-v.mp4");
    await finish(ctx(), g.id, [v]);
    const post = (extra: Partial<posts.CreatePostInput>) => posts.create(ctx(), "alice", { authorId: "alice", text: "sea", media: [], nsfw: false, ...extra });
    await expect(post({ media: [v] })).rejects.toMatchObject({ code: "media_in_use" });
    transcoded(v.key);
    await expect(post({ media: [v, { ...stored("u/alice/gen-1.jpg"), kind: "image" }] })).rejects.toMatchObject({ code: "bad_request" });
    const id = await post({ media: [v] });
    expect((await posts.detail(ctx(), id)).media[0]).toMatchObject({ kind: "video", hls: "https://m.test/u/alice/gen-v/hls/index.m3u8", poster: "https://m.test/u/alice/gen-v/hls/poster.jpg" });
    expect((await generation(ctx(), "alice", g.id)).items[0]!.used).toBe(true);
    // A video that was not generated here does not go into a post.
    const own = { ...storedVideo("u/alice/clip.mp4"), key: "u/alice/clip.mp4" };
    transcoded(own.key);
    await expect(post({ media: [own] })).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("Character look generation", () => {
  it("makes a wizard avatar before the Character exists: one square picture at the look price, refunded on failure", async () => {
    const g = await startAvatar(ctx(), "alice", { description: "round glasses", nsfw: false });
    expect(g).toMatchObject({ kind: "look", characterId: null, aspect: "1:1", count: 1, points: 4 });
    expect(env.commerce.prepare("SELECT delta, ref_type, ref_id FROM points_ledger WHERE account_id = 'alice'").all()).toEqual([{ delta: -4, ref_type: "ai_image", ref_id: g.id }]);
    await claim(ctx(), g.id);
    await finish(ctx(), g.id, []);
    expect(balanceOf("alice")).toBe(20);
    expect(env.jobs.filter((j) => j.type === "notify")).toEqual([]);
  });

  it("charges the owner per candidate against the Character, refunds the failed ones and lists them for the studio", async () => {
    const g = await startLook(ctx(), "alice", "mira", { description: "short silver hair, freckles", count: 4 });
    expect(g).toMatchObject({ kind: "look", characterId: "mira", aspect: "4:5", nsfw: true, points: 16 });
    expect(env.commerce.prepare("SELECT delta, reason, ref_type, ref_id FROM points_ledger WHERE account_id = 'alice'").all()).toEqual([{ delta: -16, reason: "generation", ref_type: "character", ref_id: "mira" }]);
    expect(env.jobs).toEqual([{ type: "creation.image", id: g.id }]);
    await claim(ctx(), g.id);
    await finish(ctx(), g.id, [stored("u/alice/gen-a.jpg"), stored("u/alice/gen-b.jpg")]);
    expect(await generation(ctx(), "alice", g.id)).toMatchObject({ status: "done", refunded: 8 });
    expect(balanceOf("alice")).toBe(12);
    // The owner waits on the studio page: no notification. Looks stay out of the composer's library.
    expect(env.jobs.filter((j) => j.type === "notify")).toEqual([]);
    expect((await library(ctx(), "alice", {}, undefined, 10)).items).toEqual([]);
    expect((await looks(ctx(), "alice", "mira", undefined, 10)).items.map((x) => x.id)).toEqual([g.id]);
  });

  it("is for the owner only", async () => {
    await expect(startLook(testCtx(env, { id: "bob", tier: 0 }, NOW), "bob", "mira", { description: "x", count: 1 })).rejects.toMatchObject({ code: "forbidden" });
    await expect(looks(testCtx(env, { id: "bob", tier: 0 }, NOW), "bob", "mira", undefined, 10)).rejects.toMatchObject({ code: "forbidden" });
    await expect(startLook(ctx(), "alice", "bob", { description: "x", count: 1 })).rejects.toMatchObject({ code: "forbidden" });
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
