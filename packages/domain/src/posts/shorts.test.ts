import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import * as posts from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
let clock: number;

const ctx = (viewer: string | null): Ctx => testCtx(env, viewer ? { id: viewer, tier: 0 } : null, ++clock);

/** A generated video of `owner` that is not transcoded yet, as creation stores it */
function generated(owner: string, n: number, frame?: string) {
  const key = `u/${owner}/gen-${n}.mp4`;
  env.content.prepare("INSERT INTO media (key, owner_id, kind, width, height, duration_ms, status, moderation, created_at) VALUES (?, ?, 'video', 720, 1280, 5000, 'ready', 'ok', 0)").run(key, owner);
  env.core
    .prepare("INSERT INTO ai_generations (id, kind, account_id, character_id, prompt, aspect, count, nsfw, points, status, items, frame_key, created_at) VALUES (?, 'video', ?, 'mira', 'p', '9:16', 1, 0, 45, 'done', ?, ?, 0)")
    .run(`g${n}`, owner, JSON.stringify([{ key, kind: "video", width: 720, height: 1280 }]), frame ?? null);
  return key;
}

const short = (actor: string, videoKey: string, extra: Partial<posts.CreateShortInput> = {}) =>
  posts.createShort(ctx(actor), actor, { authorId: "mira", videoKey, text: "dock #film", nsfw: false, visibility: "public", audio: "original", ...extra });
const ids = (list: Array<{ id: string }>) => list.map((p) => p.id);

beforeEach(() => {
  env = testEnv();
  clock = NOW;
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, is_private, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 'active', 0, 0)");
  for (const id of ["alice", "bobby", "carol"]) add.run(id, "human", id, id, null);
  add.run("mira", "character", "mira", "Mira", "alice");
  env.core.prepare("INSERT INTO follows (follower_id, followee_id, created_at) VALUES ('bobby', 'mira', 0)").run();
});

describe("Shorts", () => {
  it("publishes a generated video as the Character before it is transcoded, with the frame as cover", async () => {
    const key = generated("alice", 1, "u/alice/gen-frame.jpg");
    const id = await short("alice", key);
    const [view] = await posts.hydrate(ctx("bobby"), [id]);
    expect(view!.short).toMatchObject({ audio: "original", sound: null, following: true });
    expect(view!.short!.cover).toContain("u/alice/gen-frame.jpg");
    expect(view!.media).toHaveLength(1);
    expect(view!.media[0]!.hls).toBeUndefined();
    expect((env.content.prepare("SELECT ref FROM media WHERE key = ?").get(key) as { ref: string }).ref).toBe(`post:${id}`);
    // Not a second time
    await expect(short("alice", key)).rejects.toMatchObject({ code: "media_in_use" });
  });

  it("people post Shorts as themselves; only operators post as a Character", async () => {
    const own = await posts.createShort(ctx("alice"), "alice", { authorId: "alice", videoKey: generated("alice", 2), text: "", nsfw: false, visibility: "public", audio: "mute" });
    expect((env.content.prepare("SELECT author_id, short FROM posts WHERE id = ?").get(own) as { author_id: string; short: number })).toEqual({ author_id: "alice", short: 1 });
    await expect(posts.createShort(ctx("bobby"), "bobby", { authorId: "mira", videoKey: generated("bobby", 3), text: "", nsfw: false, visibility: "public", audio: "mute" })).rejects.toMatchObject({ code: "forbidden" });
    // Someone else's video
    await expect(short("alice", generated("bobby", 4))).rejects.toMatchObject({ code: "not_found" });
  });

  it("an upload must be transcoded first", async () => {
    env.content.prepare("INSERT INTO media (key, owner_id, kind, status, moderation, created_at) VALUES ('u/alice/clip.mp4', 'alice', 'video', 'processing', 'ok', 0)").run();
    await expect(short("alice", "u/alice/clip.mp4")).rejects.toMatchObject({ code: "media_in_use" });
    env.content.prepare("UPDATE media SET status = 'ready', hls_key = 'u/alice/clip.mp4.hls/index.m3u8' WHERE key = 'u/alice/clip.mp4'").run();
    const id = await short("alice", "u/alice/clip.mp4");
    const [view] = await posts.hydrate(ctx("carol"), [id]);
    expect(view!.media[0]!.hls).toContain("index.m3u8");
  });

  it("lists: profile tab, Following, signed-out trending; ordinary posts stay out", async () => {
    const a = await short("alice", generated("alice", 5));
    await posts.create(ctx("alice"), "alice", { authorId: "mira", text: "plain post", media: [], nsfw: false });
    const b = await short("alice", generated("alice", 6), { visibility: "followers" });
    expect(ids((await posts.shortsByAuthor(ctx("carol"), "mira", undefined, 10)).items)).toEqual([a]);
    expect(ids((await posts.shortsByAuthor(ctx("bobby"), "mira", undefined, 10)).items)).toEqual([b, a]);
    expect(ids((await posts.shortsFollowing(ctx("bobby"), "bobby", undefined, 10)).items)).toEqual([b, a]);
    expect((await posts.shortsFollowing(ctx("carol"), "carol", undefined, 10)).items).toEqual([]);
    expect(ids((await posts.trendingShorts(ctx(null), undefined, 10)).items)).toEqual([a]);
    const page = await posts.shortViews(ctx("bobby"), await posts.shortsByAuthor(ctx("bobby"), "mira", undefined, 10));
    expect(page.items.every((s) => s.tippable === false)).toBe(true);
  });

  it("a Short with a sound counts the use; a taken-down sound plays as nothing", async () => {
    env.content.prepare("INSERT INTO sounds (id, owner_id, title, media_key, duration_ms, created_at) VALUES ('s1', 'carol', 'Tide', 'u/carol/a.mp3', 30000, 0)").run();
    const id = await short("alice", generated("alice", 7), { audio: "sound", sound: { id: "s1", startMs: 2000 } });
    let [view] = await posts.hydrate(ctx("bobby"), [id]);
    expect(view!.short).toMatchObject({ audio: "sound", sound: { id: "s1", title: "Tide", startMs: 2000 } });
    expect((env.content.prepare("SELECT uses FROM sounds WHERE id = 's1'").get() as { uses: number }).uses).toBe(1);
    env.content.prepare("UPDATE sounds SET removed_at = 1 WHERE id = 's1'").run();
    [view] = await posts.hydrate(ctx("bobby"), [id]);
    expect(view!.short!.sound).toBeNull();
    await expect(short("alice", generated("alice", 8), { audio: "sound" })).rejects.toMatchObject({ code: "bad_request" });
  });
});
