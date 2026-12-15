import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { block } from "../graph/index.ts";
import { report, setRemoved } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { create, createSound, reel, sound, soundStories } from "./index.ts";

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
