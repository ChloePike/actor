import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { block } from "../graph/index.ts";
import { report, setRemoved } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { create, createOfficialSound, createSound, editOfficialSound, officialSounds, reel, sound, soundList, soundStories } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
let clock: number;

const ctx = (id: string): Ctx => testCtx(env, { id, tier: 1 }, ++clock);

function upload(owner: string, n: number, kind: "image" | "audio", bytes = 1000) {
  const key = `u/${owner}/${n}.${kind === "image" ? "jpg" : "mp3"}`;
  env.content.prepare("INSERT INTO media (key, owner_id, kind, bytes, created_at) VALUES (?, ?, ?, ?, 0)").run(key, owner, kind, bytes);
  return key;
}
const image = (owner: string, n: number) => ({ key: upload(owner, n, "image"), kind: "image" as const, width: 1080, height: 1920 });
const uses = (id: string) => (env.content.prepare("SELECT uses FROM sounds WHERE id = ?").get(id) as { uses: number }).uses;

beforeEach(() => {
  env = testEnv({ tiers: { "1": { storiesPerDay: 10 } }, "sound.max_bytes": 5000, "sound.max_seconds": 120 });
  clock = NOW;
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("alice", "human", "alice", "Alice", null);
  add.run("bobby", "human", "bobby", "Bobby", null);
  add.run("carol", "human", "carol", "Carol", null);
});

describe("sounds", () => {
  it("claims the audio upload once and enforces the configured limits", async () => {
    const key = upload("alice", 1, "audio");
    await expect(createSound(ctx("bobby"), "bobby", { authorId: "bobby", key, title: "x", durationMs: 1000 })).rejects.toMatchObject({ code: "not_found" });
    await expect(createSound(ctx("alice"), "alice", { authorId: "alice", key, title: "x", durationMs: 121_000 })).rejects.toMatchObject({ code: "sound_too_large" });
    await expect(createSound(ctx("alice"), "alice", { authorId: "alice", key: upload("alice", 2, "audio", 6000), title: "x", durationMs: 1000 })).rejects.toMatchObject({ code: "sound_too_large" });
    const id = await createSound(ctx("alice"), "alice", { authorId: "alice", key, title: "Rain", durationMs: 30_000 });
    await expect(createSound(ctx("alice"), "alice", { authorId: "alice", key, title: "again", durationMs: 30_000 })).rejects.toMatchObject({ code: "not_found" });
    expect(await sound(ctx("bobby"), id)).toMatchObject({ title: "Rain", owner: { id: "alice" }, uses: 0, durationMs: 30_000 });
  });

  it("is reused by other Stories, counted, listed, and muted by a takedown", async () => {
    const id = await createSound(ctx("alice"), "alice", { authorId: "alice", key: upload("alice", 1, "audio"), title: "Rain", durationMs: 30_000 });
    const mine = await create(ctx("alice"), "alice", { authorId: "alice", media: image("alice", 2), nsfw: false, sound: { id, startMs: 5000 } });
    const theirs = await create(ctx("bobby"), "bobby", { authorId: "bobby", media: image("bobby", 1), nsfw: false, sound: { id, startMs: 0 } });
    await expect(create(ctx("bobby"), "bobby", { authorId: "bobby", media: image("bobby", 2), nsfw: false, sound: { id, startMs: 30_000 } })).rejects.toMatchObject({ code: "bad_request" });
    expect(uses(id)).toBe(2);

    expect((await reel(ctx("carol"), "alice")).items[0]?.sound).toMatchObject({ id, title: "Rain", startMs: 5000, owner: { id: "alice" }, url: "https://m.test/u/alice/1.mp3" });
    expect((await soundStories(ctx("carol"), id, undefined, 10)).items.map((s) => s.id)).toEqual([theirs, mine]);
    await block(ctx("bobby"), "bobby", "carol", "block");
    expect((await soundStories(ctx("carol"), id, undefined, 10)).items.map((s) => s.id)).toEqual([mine]);

    await report(ctx("carol"), "carol", "sound", id, "copyright");
    await setRemoved(ctx("carol"), "sound", id, true);
    expect((await reel(ctx("carol"), "alice")).items[0]?.sound).toBeNull();
    await expect(sound(ctx("carol"), id)).rejects.toMatchObject({ code: "not_found" });
    await expect(create(ctx("carol"), "carol", { authorId: "carol", media: image("carol", 1), nsfw: false, sound: { id, startMs: 0 } })).rejects.toMatchObject({ code: "not_found" });
    expect(env.content.prepare("SELECT status FROM reports WHERE subject = 'sound'").get()).toEqual({ status: "actioned" });

    await setRemoved(ctx("carol"), "sound", id, false);
    expect((await reel(ctx("carol"), "alice")).items[0]?.sound).toMatchObject({ id });
  });
});

describe("official sounds and the music picker", () => {
  const official = (n: number, title: string, artist = "Studio") => createOfficialSound(ctx("carol"), "carol", { key: upload("carol", n, "audio"), title, artist, coverKey: null, durationMs: 60_000 });
  const titles = async (viewer: string, list: "official" | "mine" | "search", q?: string, cursor?: string, limit = 10) => {
    const p = await soundList(ctx(viewer), viewer, { list, q }, cursor, limit);
    return { titles: p.items.map((x) => x.title), next: p.next };
  };

  it("shows an official sound as the platform's, with its artist and cover, and pages the Official tab", async () => {
    const cover = upload("carol", 9, "image");
    const id = await createOfficialSound(ctx("carol"), "carol", { key: upload("carol", 1, "audio"), title: "Morning Light", artist: "House Band", coverKey: cover, durationMs: 90_000 });
    expect(await sound(ctx("alice"), id)).toMatchObject({ official: true, owner: null, artist: "House Band", cover: `https://m.test/${cover}` });
    expect(env.content.prepare("SELECT ref FROM media WHERE key = ?").get(cover)).toEqual({ ref: `sound-cover:${id}` });
    await official(2, "Rain Walk");
    await official(3, "Night Drive");
    const first = await titles("alice", "official", undefined, undefined, 2);
    expect(first.titles).toEqual(["Night Drive", "Rain Walk"]);
    expect((await titles("alice", "official", undefined, first.next!, 2)).titles).toEqual(["Morning Light"]);
    // A Story with it shows no owner
    await create(ctx("alice"), "alice", { authorId: "alice", media: image("alice", 5), nsfw: false, sound: { id, startMs: 0 } });
    expect((await reel(ctx("bobby"), "alice")).items[0]?.sound).toMatchObject({ id, owner: null, official: true, artist: "House Band" });
  });

  it("lists one's own sounds apart from the official ones, and searches titles", async () => {
    await createSound(ctx("alice"), "alice", { authorId: "alice", key: upload("alice", 1, "audio"), title: "Rainy Window", durationMs: 30_000 });
    await createSound(ctx("bobby"), "bobby", { authorId: "bobby", key: upload("bobby", 1, "audio"), title: "Rain Dance", durationMs: 30_000 });
    await official(1, "Rain Walk");
    // A two-letter non-Latin title, as CJK titles often are
    await official(2, "\u665a\u5b89");
    expect((await titles("alice", "mine")).titles).toEqual(["Rainy Window"]);
    expect((await titles("carol", "mine")).titles).toEqual([]);
    expect((await titles("alice", "search", "rain")).titles).toEqual(["Rain Walk", "Rain Dance", "Rainy Window"]);
    const paged = await titles("alice", "search", "rain", undefined, 2);
    expect((await titles("alice", "search", "rain", paged.next!, 2)).titles).toEqual(["Rainy Window"]);
    // A short query only looks through the official sounds
    expect((await titles("alice", "search", "\u665a\u5b89")).titles).toEqual(["\u665a\u5b89"]);
    expect((await titles("alice", "search", "ra")).titles).toEqual(["Rain Walk"]);
    // Blocked owners' sounds drop out; edits are searchable
    await block(ctx("bobby"), "bobby", "alice", "block");
    expect((await titles("alice", "search", "rain")).titles).toEqual(["Rain Walk", "Rainy Window"]);
    const id = (await officialSounds(ctx("carol"), undefined, 10)).items.find((x) => x.title === "Rain Walk")!.id;
    await editOfficialSound(ctx("carol"), "carol", id, { title: "Sunny Walk", artist: "", coverKey: null });
    expect((await titles("alice", "search", "sunny")).titles).toEqual(["Sunny Walk"]);
    expect(await sound(ctx("alice"), id)).toMatchObject({ artist: null });
  });

  it("is taken down without a strike on the staff member who uploaded it", async () => {
    const id = await official(1, "Rain Walk");
    await setRemoved(ctx("carol"), "sound", id, true);
    expect((await titles("alice", "official")).titles).toEqual([]);
    expect((await officialSounds(ctx("carol"), undefined, 10)).items).toMatchObject([{ id, removed: true }]);
    expect(env.core.prepare("SELECT COUNT(*) AS n FROM account_penalties").get()).toEqual({ n: 0 });
  });
});
