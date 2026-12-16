import { beforeEach, describe, expect, it } from "vitest";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import * as media from "../media/index.ts";
import * as stories from "../stories/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { blockingLabels, blocks, markMediaClean, scanSource, takeDownMedia } from "./index.ts";

const blockId = () => (env.content.prepare("SELECT id FROM moderation_blocks").get() as { id: string }).id;

const NOW = 1_800_000_000_000;
let env: TestEnv;
const ctx = (now = NOW) => testCtx(env, { id: "alice", tier: 0 }, now);

function upload(key: string, kind: "image" | "video" = "image", owner = "alice") {
  env.content.prepare("INSERT INTO media (key, owner_id, kind, created_at) VALUES (?, ?, ?, 0)").run(key, owner, kind);
}

beforeEach(() => {
  env = testEnv({ "moderation.thresholds": CONFIG_DEFAULTS["moderation.thresholds"] });
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, avatar_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)");
  add.run("alice", "human", "alice", "Alice", null, null);
  add.run("mira", "character", "mira", "Mira", "alice", "u/alice/bad.jpg");
  add.run("bob", "human", "bob", "Bob", null, "u/alice/bad.jpg");
});

describe("blockingLabels", () => {
  it("blocks only configured labels at or above their threshold; NSFW alone never blocks", async () => {
    const c = ctx();
    expect(await blockingLabels(c, { labels: ["sexual"], scores: { sexual: 0.99 } })).toEqual([]);
    const blocked = await blockingLabels(c, { labels: ["sexual", "child_sexual_exploitation"], scores: { sexual: 0.9, child_sexual_exploitation: 0.4 } });
    expect([...blocked]).toEqual(["child_sexual_exploitation"]);
    expect(blocked.scores).toEqual({ child_sexual_exploitation: 0.4 });
    expect(await blockingLabels(c, { labels: ["real_person_sexual"], scores: { real_person_sexual: 0.5 } })).toEqual([]);
    // Text verdicts have no scores and count as certain.
    expect(await blockingLabels(c, { labels: ["hate", "privacy"] })).toEqual(["hate"]);
  });
});

describe("media moderation", () => {
  it("scans images directly, videos by their poster once transcoded, and each upload once", async () => {
    upload("u/alice/a.jpg");
    upload("u/alice/v.mp4", "video");
    const c = ctx();
    expect(await scanSource(c, "u/alice/a.jpg")).toEqual({ imageKey: "u/alice/a.jpg", ownerId: "alice" });
    expect(await scanSource(c, "u/alice/v.mp4")).toBeNull();
    env.content.prepare("UPDATE media SET status = 'ready' WHERE key = 'u/alice/v.mp4'").run();
    expect(await scanSource(c, "u/alice/v.mp4")).toEqual({ imageKey: "u/alice/v/hls/poster.jpg", ownerId: "alice" });
    await markMediaClean(c, "u/alice/a.jpg");
    expect(await scanSource(c, "u/alice/a.jpg")).toBeNull();
  });

  it("hides the Story that claimed a blocked upload, holds the file for review, logs it and notifies the uploader", async () => {
    upload("u/alice/s.jpg");
    const id = await stories.create(ctx(), "alice", { authorId: "mira", media: { key: "u/alice/s.jpg", kind: "image", width: 1, height: 1 }, nsfw: false });
    env.jobs.length = 0;
    await takeDownMedia(ctx(NOW + 1), "u/alice/s.jpg", ["hate"]);
    expect(env.content.prepare("SELECT removed_at FROM stories WHERE id = ?").get(id)).toEqual({ removed_at: NOW + 1 });
    const decision = env.core.prepare("SELECT id, reason, subject, subject_id, actor_id FROM account_penalties").get() as { id: string };
    expect(decision).toMatchObject({ reason: "hate", subject: "media", subject_id: "u/alice/s.jpg", actor_id: null });
    expect(env.jobs).toEqual([
      { type: "notify", accountId: "alice", kind: "content_removed", actorId: "", subjectId: decision.id },
      { type: "media.hold", blockId: blockId() },
    ]);
    const log = await blocks(ctx(), "pending", undefined, 10);
    expect(log.items).toMatchObject([
      { subject: "media", subject_id: "u/alice/s.jpg", owner_id: "alice", labels: ["hate"], status: "pending", held: true, preview_url: "https://m.test/q/u/alice/s.jpg" },
    ]);
  });

  it("deletes child sexual exploitation at once and never keeps it for review", async () => {
    upload("u/alice/s.jpg");
    const id = await stories.create(ctx(), "alice", { authorId: "mira", media: { key: "u/alice/s.jpg", kind: "image", width: 1, height: 1 }, nsfw: false });
    env.jobs.length = 0;
    await takeDownMedia(ctx(NOW + 1), "u/alice/s.jpg", ["child_sexual_exploitation"]);
    expect(env.content.prepare("SELECT COUNT(*) AS n FROM stories WHERE id = ?").get(id)).toEqual({ n: 0 });
    expect(env.jobs).toContainEqual({ type: "media.delete", keys: ["u/alice/s.jpg"], prefixes: [] });
    expect(env.jobs.some((j) => j.type === "media.hold")).toBe(false);
    expect((await blocks(ctx(), null, undefined, 10)).items).toMatchObject([{ status: null, held: false, preview_url: null }]);
    expect((await blocks(ctx(), "pending", undefined, 10)).items).toEqual([]);
  });

  it("otherwise removes the uploader's posts and clears their accounts' avatars using it", async () => {
    upload("u/alice/bad.jpg");
    const post = env.content.prepare("INSERT INTO posts (id, author_id, media, created_at, updated_at) VALUES (?, ?, ?, 0, 0)");
    post.run("p1", "mira", JSON.stringify([{ key: "u/alice/bad.jpg", kind: "image", width: 1, height: 1 }]));
    post.run("p2", "mira", JSON.stringify([{ key: "u/alice/good.jpg", kind: "image", width: 1, height: 1 }]));
    await takeDownMedia(ctx(), "u/alice/bad.jpg", ["hate"]);
    expect(env.content.prepare("SELECT id, status FROM posts ORDER BY id").all()).toEqual([
      { id: "p1", status: "removed" },
      { id: "p2", status: "published" },
    ]);
    // Only accounts the uploader owns are touched.
    expect(env.core.prepare("SELECT id, avatar_key FROM accounts WHERE id IN ('mira', 'bob') ORDER BY id").all()).toEqual([
      { id: "bob", avatar_key: "u/alice/bad.jpg" },
      { id: "mira", avatar_key: null },
    ]);
    expect(env.content.prepare("SELECT moderation FROM media WHERE key = 'u/alice/bad.jpg'").get()).toEqual({ moderation: "blocked" });
    expect(env.jobs).toContainEqual({ type: "media.hold", blockId: blockId() });
  });

  it("claims chat images for their message, queues their scan, and on a block names the message to strip", async () => {
    upload("u/alice/chat.jpg");
    upload("u/alice/clean.jpg");
    upload("u/bob/theirs.jpg", "image", "bob");
    await markMediaClean(ctx(), "u/alice/clean.jpg");
    const ref = media.messageRef("dm-1", "m1");
    await media.claimForMessage(ctx(), "alice", ref, [{ key: "u/alice/chat.jpg", kind: "image" }, { key: "u/alice/clean.jpg", kind: "image" }]);
    expect(env.jobs).toEqual([]);
    expect(env.content.prepare("SELECT key FROM image_scan_queue").all()).toEqual([{ key: "u/alice/chat.jpg" }]);
    // Someone else's upload, or one already sent, is refused and nothing stays claimed.
    await expect(media.claimForMessage(ctx(), "alice", media.messageRef("dm-1", "m2"), [{ key: "u/alice/chat.jpg", kind: "image" }])).rejects.toMatchObject({ code: "media_in_use" });
    await expect(media.claimForMessage(ctx(), "alice", media.messageRef("dm-1", "m3"), [{ key: "u/bob/theirs.jpg", kind: "image" }])).rejects.toMatchObject({ code: "media_in_use" });
    expect(env.content.prepare("SELECT key FROM media WHERE ref IS NOT NULL ORDER BY key").all()).toEqual([{ key: "u/alice/chat.jpg" }, { key: "u/alice/clean.jpg" }]);

    env.jobs.length = 0;
    expect(await takeDownMedia(ctx(), "u/alice/chat.jpg", ["hate"])).toEqual({ message: { conversationId: "dm-1", messageId: "m1" } });
    expect(env.content.prepare("SELECT moderation FROM media WHERE key = 'u/alice/chat.jpg'").get()).toEqual({ moderation: "blocked" });
    expect(env.jobs).toEqual([
      expect.objectContaining({ type: "notify", accountId: "alice", kind: "content_removed" }),
      { type: "media.hold", blockId: blockId() },
    ]);
    // Blocked uploads cannot be sent again
    await media.releaseMessage(ctx(), ref);
    await expect(media.claimForMessage(ctx(), "alice", ref, [{ key: "u/alice/chat.jpg", kind: "image" }])).rejects.toMatchObject({ code: "media_in_use" });
  });

  it("removes Stories that reused a blocked upload from the library", async () => {
    upload("u/alice/lib.jpg");
    env.content.prepare("UPDATE media SET status = 'ready' WHERE key = 'u/alice/lib.jpg'").run();
    const id = await stories.create(ctx(), "alice", { authorId: "alice", library: "u/alice/lib.jpg", nsfw: false });
    await takeDownMedia(ctx(NOW + 1), "u/alice/lib.jpg", ["hate"]);
    expect(env.content.prepare("SELECT removed_at FROM stories WHERE id = ?").get(id)).toEqual({ removed_at: NOW + 1 });
  });
});

