import { AppError, type Job } from "@app/core";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { create, enforceVideoCap, markSeen, quota, reel, remove, ringOf, sweepExpired, viewers } from "./index.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3600_000;
let env: TestEnv;
let core: TestEnv["core"];
let content: TestEnv["content"];

const ctx = (viewer: Ctx["viewer"], now = NOW) => testCtx(env, viewer, now);

/** Registers an upload as media.requestUpload does and returns the Story media input for it */
function upload(owner: string, n = 1, kind: "image" | "video" = "image", durationMs?: number) {
  const key = `u/${owner}/${n}.${kind === "image" ? "jpg" : "mp4"}`;
  content.prepare("INSERT OR IGNORE INTO media (key, owner_id, kind, created_at) VALUES (?, ?, ?, 0)").run(key, owner, kind);
  return { key, kind, width: 1080, height: 1920, durationMs };
}
const image = (owner: string, n = 1) => upload(owner, n);
const count = (sql: string) => (content.prepare(sql).get() as { n: number }).n;

beforeEach(() => {
  env = testEnv({ tiers: { "0": { storiesPerDay: 1 }, "1": { storiesPerDay: 3 } } });
  core = env.core;
  content = env.content;
  const add = core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("alice", "human", "alice", "Alice", null);
  add.run("bob", "human", "bob", "Bob", null);
  add.run("mira", "character", "mira", "Mira", "alice");
});

describe("stories", () => {
  it("enforces the daily cap of the poster's tier with a story_limit error", async () => {
    const free = ctx({ id: "alice", tier: 0 });
    await create(free, "alice", { authorId: "alice", media: image("alice"), nsfw: false });
    const err = await create(free, "alice", { authorId: "alice", media: image("alice", 2), nsfw: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ code: "story_limit", details: { limit: 1 } });

    const paid = ctx({ id: "alice", tier: 1 });
    await create(paid, "alice", { authorId: "alice", media: image("alice", 3), nsfw: false });
    expect(await quota(paid, "alice")).toEqual({ limit: 3, used: 2, ttlHours: 24 });
    // The window is rolling: a day later the old stories no longer count.
    expect(await quota(ctx({ id: "alice", tier: 0 }, NOW + 25 * HOUR), "alice")).toEqual({ limit: 1, used: 0, ttlHours: 24 });
  });

  it("counts the cap per account, so a Character has its own", async () => {
    const c = ctx({ id: "alice", tier: 0 });
    await create(c, "alice", { authorId: "alice", media: image("alice"), nsfw: false });
    await create(c, "alice", { authorId: "mira", media: image("alice", 2), nsfw: false });
    expect(await quota(c, "mira")).toEqual({ limit: 1, used: 1, ttlHours: 24 });
  });

  it("rejects media uploaded by someone else and accounts the actor cannot manage", async () => {
    const c = ctx({ id: "alice", tier: 0 });
    await expect(create(c, "alice", { authorId: "alice", media: image("bob"), nsfw: false })).rejects.toMatchObject({ code: "forbidden" });
    await expect(create(c, "alice", { authorId: "bob", media: image("alice"), nsfw: false })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("records each viewer once and does not count the author", async () => {
    const id = await create(ctx({ id: "alice", tier: 0 }), "alice", { authorId: "alice", media: image("alice"), nsfw: false });
    const bob = ctx({ id: "bob", tier: 0 }, NOW + 1);
    await markSeen(bob, "bob", id);
    await markSeen(bob, "bob", id);
    await markSeen(ctx({ id: "alice", tier: 0 }, NOW + 1), "alice", id);
    const row = content.prepare("SELECT views FROM stories WHERE id = ?").get(id) as { views: number };
    expect(row.views).toBe(1);
    expect(content.prepare("SELECT COUNT(*) AS n FROM story_views").get()).toEqual({ n: 2 });
  });

  it("ignores views of expired or unknown stories", async () => {
    const id = await create(ctx({ id: "alice", tier: 0 }), "alice", { authorId: "alice", media: image("alice"), nsfw: false });
    await markSeen(ctx({ id: "bob", tier: 0 }, NOW + 25 * HOUR), "bob", id);
    await markSeen(ctx({ id: "bob", tier: 0 }), "bob", "missing");
    expect(content.prepare("SELECT COUNT(*) AS n FROM story_views").get()).toEqual({ n: 0 });
  });

  it("lists live stories oldest first with seen state; view counts only for managers", async () => {
    const paid = ctx({ id: "alice", tier: 1 });
    const first = await create(paid, "alice", { authorId: "mira", media: image("alice", 1), nsfw: true });
    const second = await create(ctx({ id: "alice", tier: 1 }, NOW + 1000), "alice", { authorId: "mira", media: image("alice", 2), nsfw: false });
    content.prepare("UPDATE stories SET media = json_set(media, '$.hls', 'u/alice/2/hls/index.m3u8') WHERE id = ?").run(second);
    await markSeen(ctx({ id: "bob", tier: 0 }, NOW + 2000), "bob", first);

    const forBob = await reel(ctx({ id: "bob", tier: 0 }, NOW + 3000), "mira");
    expect(forBob.canManage).toBe(false);
    expect(forBob.account.creator).toEqual({ id: "alice", username: "alice" });
    expect(forBob.items.map((s) => [s.id, s.seen, s.nsfw, s.views])).toEqual([
      [first, true, true, null],
      [second, false, false, null],
    ]);
    expect(forBob.items[1]!.media).toMatchObject({ kind: "image", hls: "https://m.test/u/alice/2/hls/index.m3u8" });

    const forOwner = await reel(ctx({ id: "alice", tier: 1 }, NOW + 3000), "mira");
    expect(forOwner.canManage).toBe(true);
    expect(forOwner.items.map((s) => s.views)).toEqual([1, 0]);

    expect((await reel(ctx({ id: "bob", tier: 0 }, NOW + 25 * HOUR), "mira")).items).toEqual([]);
  });

  it("lets only managers delete a story", async () => {
    const id = await create(ctx({ id: "alice", tier: 0 }), "alice", { authorId: "mira", media: image("alice"), nsfw: false });
    await markSeen(ctx({ id: "bob", tier: 0 }), "bob", id);
    await expect(remove(ctx({ id: "bob", tier: 0 }), "bob", id)).rejects.toMatchObject({ code: "forbidden" });
    await remove(ctx({ id: "alice", tier: 0 }), "alice", id);
    expect(content.prepare("SELECT COUNT(*) AS n FROM stories").get()).toEqual({ n: 0 });
    expect(content.prepare("SELECT COUNT(*) AS n FROM story_views").get()).toEqual({ n: 0 });
  });

  it("claims the upload: unknown keys and keys used by another Story are refused", async () => {
    const c = ctx({ id: "alice", tier: 1 });
    const media = image("alice");
    await create(c, "alice", { authorId: "alice", media, nsfw: false });
    await expect(create(c, "alice", { authorId: "alice", media, nsfw: false })).rejects.toMatchObject({ code: "media_in_use" });
    const never = { key: "u/alice/never-issued.jpg", kind: "image" as const, width: 1, height: 1 };
    await expect(create(c, "alice", { authorId: "alice", media: never, nsfw: false })).rejects.toMatchObject({ code: "media_in_use" });
    expect(count("SELECT COUNT(*) AS n FROM stories")).toBe(1);
  });

  it("refuses videos whose declared duration is over the cap", async () => {
    const c = ctx({ id: "alice", tier: 0 });
    await expect(create(c, "alice", { authorId: "alice", media: upload("alice", 1, "video", 61_000), nsfw: false })).rejects.toMatchObject({
      code: "story_video_too_long",
      details: { seconds: 60 },
    });
    await create(c, "alice", { authorId: "alice", media: upload("alice", 2, "video", 59_000), nsfw: false });
  });
});

describe("story viewers", () => {
  it("lists viewers most recent first for managers, without the author, page by page", async () => {
    const id = await create(ctx({ id: "alice", tier: 0 }), "alice", { authorId: "mira", media: image("alice"), nsfw: false });
    const add = core.prepare("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES (?, 'human', ?, ?, 0, 0)");
    for (const v of ["v1", "v2", "v3"]) add.run(v, v, v);
    await markSeen(ctx({ id: "v1", tier: 0 }, NOW + 1), "v1", id);
    await markSeen(ctx({ id: "mira", tier: 0 }, NOW + 2), "mira", id);
    await markSeen(ctx({ id: "v2", tier: 0 }, NOW + 3), "v2", id);
    await markSeen(ctx({ id: "v3", tier: 0 }, NOW + 3), "v3", id);

    const owner = ctx({ id: "alice", tier: 0 }, NOW + 10);
    const first = await viewers(owner, "alice", id, undefined, 2);
    expect(first.items.map((v) => v.account.id)).toEqual(["v3", "v2"]);
    expect(first.items[0]!.viewedAt).toBe(new Date(NOW + 3).toISOString());
    const second = await viewers(owner, "alice", id, first.next!, 2);
    expect(second).toMatchObject({ items: [{ account: { id: "v1" } }], next: null });

    await expect(viewers(ctx({ id: "bob", tier: 0 }), "bob", id, undefined, 20)).rejects.toMatchObject({ code: "forbidden" });
    await expect(viewers(owner, "alice", "missing", undefined, 20)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("profile ring", () => {
  it("counts live Stories and the viewer's unseen ones, hidden from blocked viewers and non-followers of private accounts", async () => {
    const c = ctx({ id: "alice", tier: 1 });
    const first = await create(c, "alice", { authorId: "alice", media: image("alice", 1), nsfw: false });
    await create(c, "alice", { authorId: "alice", media: image("alice", 2), nsfw: false });
    await markSeen(ctx({ id: "bob", tier: 0 }), "bob", first);
    const alice = { id: "alice", is_private: 0 };

    expect(await ringOf(ctx({ id: "bob", tier: 0 }), alice)).toEqual({ total: 2, unseen: 1 });
    expect(await ringOf(ctx(null), alice)).toEqual({ total: 2, unseen: 2 });
    expect(await ringOf(ctx({ id: "bob", tier: 0 }, NOW + 25 * HOUR), alice)).toBeNull();
    core.prepare("UPDATE accounts SET is_private = 1 WHERE id = 'alice'").run();
    expect(await ringOf(ctx({ id: "bob", tier: 0 }), { id: "alice", is_private: 1 })).toBeNull();
    expect(await ringOf(ctx({ id: "alice", tier: 0 }), { id: "alice", is_private: 1 })).toEqual({ total: 2, unseen: 2 });
    core.prepare("UPDATE accounts SET is_private = 0 WHERE id = 'alice'").run();
    core.prepare("INSERT INTO blocks (account_id, target_id, kind, created_at) VALUES ('alice', 'bob', 'block', 0)").run();
    expect(await ringOf(ctx({ id: "bob", tier: 0 }), alice)).toBeNull();
  });
});

describe("story cleanup", () => {
  const deletes = () => env.jobs.filter((j): j is Extract<Job, { type: "media.delete" }> => j.type === "media.delete");

  it("purges Stories a day after expiry with their views and media, in batches bounded by view counts", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await create(ctx({ id: "alice", tier: 1 }, NOW + i), "alice", { authorId: "alice", media: upload("alice", i, i === 1 ? "video" : "image"), nsfw: false }));
    for (const v of ["bob", "mira"]) for (const id of ids) await markSeen(ctx({ id: v, tier: 0 }, NOW + 10), v, id);
    const live = await create(ctx({ id: "bob", tier: 0 }, NOW + 30 * HOUR), "bob", { authorId: "bob", media: image("bob"), nsfw: false });

    // Expired but inside the one-day grace: nothing happens.
    expect(await sweepExpired(ctx(null, NOW + 40 * HOUR))).toEqual({ purged: 0, more: false });

    const later = ctx(null, NOW + 49 * HOUR);
    expect(await sweepExpired(later, { maxViews: 3 })).toEqual({ purged: 1, more: true });
    expect(await sweepExpired(later, { maxViews: 3 })).toEqual({ purged: 1, more: true });
    expect(await sweepExpired(later, { maxViews: 3 })).toEqual({ purged: 1, more: false });

    expect(content.prepare("SELECT id FROM stories").all()).toEqual([{ id: live }]);
    expect(count("SELECT COUNT(*) AS n FROM story_views")).toBe(0);
    expect(content.prepare("SELECT key FROM media").all()).toEqual([{ key: "u/bob/1.jpg" }]);
    expect(deletes()).toEqual([
      { type: "media.delete", keys: ["u/alice/0.jpg"], prefixes: [] },
      { type: "media.delete", keys: ["u/alice/1.mp4"], prefixes: ["u/alice/1/hls/"] },
      { type: "media.delete", keys: ["u/alice/2.jpg"], prefixes: [] },
    ]);
  });

  it("removes a Story whose transcoded video is over the cap and notifies the poster", async () => {
    const id = await create(ctx({ id: "alice", tier: 0 }), "alice", { authorId: "mira", media: upload("alice", 1, "video", 30_000), nsfw: false });
    const c = ctx(null, NOW + 1);
    expect(await enforceVideoCap(c, id, 60_900)).toBe(false);
    expect(await enforceVideoCap(c, id, 75_000)).toBe(true);
    expect(count("SELECT COUNT(*) AS n FROM stories")).toBe(0);
    expect(env.jobs).toEqual([
      { type: "media.delete", keys: ["u/alice/1.mp4"], prefixes: ["u/alice/1/hls/"] },
      { type: "notify", accountId: "alice", kind: "story_too_long", actorId: "", subjectId: id },
    ]);
    expect(await enforceVideoCap(c, id, 75_000)).toBe(false);
  });

  it("deletes the media of a Story its owner removes", async () => {
    const id = await create(ctx({ id: "alice", tier: 0 }), "alice", { authorId: "alice", media: image("alice"), nsfw: false });
    await remove(ctx({ id: "alice", tier: 0 }), "alice", id);
    expect(deletes()).toEqual([{ type: "media.delete", keys: ["u/alice/1.jpg"], prefixes: [] }]);
  });
});
