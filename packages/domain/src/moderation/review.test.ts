import { beforeEach, describe, expect, it } from "vitest";
import * as chat from "../chat/index.ts";
import type { Ctx } from "../context.ts";
import * as posts from "../posts/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { finish } from "../creation/index.ts";
import { blocks, decideAppeal, expireQuarantine, fileAppeal, heldObjects, holdGenerated, queue, reviewBlock, setRemoved, takeDownEpisode, takeDownMedia } from "./index.ts";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
let env: TestEnv;
const as = (id: string | null, now = NOW): Ctx => ({ ...testCtx(env, id ? { id, tier: 0, role: id.startsWith("mod") ? "moderator" : undefined } : null, now), rate: { hit: async () => true, restrict: async () => {} } });
const block = () => env.content.prepare("SELECT id, status, objects, penalty_id, reviewed_by FROM moderation_blocks ORDER BY id DESC LIMIT 1").get() as { id: string; status: string | null; objects: string | null; penalty_id: string | null; reviewed_by: string | null };
const penalty = (id: string) => env.core.prepare("SELECT reversed_at FROM account_penalties WHERE id = ?").get(id) as { reversed_at: number | null };
const postStatus = (id: string) => (env.content.prepare("SELECT status FROM posts WHERE id = ?").get(id) as { status: string }).status;
const notices = () => env.jobs.flatMap((j) => (j.type === "notify" ? [`${j.accountId}:${j.kind}:${j.subjectId}`] : []));

function upload(key: string, owner: string, ref: string | null = null) {
  env.content.prepare("INSERT INTO media (key, owner_id, kind, status, ref, created_at) VALUES (?, ?, 'image', 'ready', ?, 0)").run(key, owner, ref);
}

beforeEach(() => {
  env = testEnv({ "moderation.thresholds": { hate: 0.5 } });
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, avatar_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)");
  for (const a of ["ann", "bo", "mod1", "mod2"]) add.run(a, "human", a, a, null, null);
  add.run("mira", "character", "mira", "Mira", "ann", "u/ann/face.jpg");
});

describe("AI blocks of uploads wait for review", () => {
  it("hides a post reply at once, keeps the file in quarantine, and an overturn restores everything", async () => {
    const post = env.content.prepare("INSERT INTO posts (id, author_id, kind, media, reply_to, replies, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)");
    post.run("root", "bo", "post", "[]", null, 1);
    post.run("r1", "mira", "reply", JSON.stringify([{ key: "u/ann/a.jpg", kind: "image", width: 1, height: 1 }]), "root", 0);
    upload("u/ann/a.jpg", "ann", "post:r1");
    env.jobs.length = 0;
    await takeDownMedia(as(null), "u/ann/a.jpg", ["hate"]);
    expect(postStatus("r1")).toBe("removed");
    expect(env.content.prepare("SELECT replies FROM posts WHERE id = 'root'").get()).toEqual({ replies: 0 });
    const b = block();
    expect(b).toMatchObject({ status: "pending", objects: "held" });
    expect(await heldObjects(as(null), b.id)).toEqual({ state: "held", keys: ["u/ann/a.jpg"], prefixes: [], privateKeys: [] });
    expect(env.jobs).toContainEqual({ type: "media.hold", blockId: b.id });

    env.jobs.length = 0;
    expect(await reviewBlock(as("mod1", NOW + 1), "mod1", b.id, "overturn")).toEqual({ message: null });
    expect(postStatus("r1")).toBe("published");
    expect(env.content.prepare("SELECT replies FROM posts WHERE id = 'root'").get()).toEqual({ replies: 1 });
    expect(env.content.prepare("SELECT moderation FROM media WHERE key = 'u/ann/a.jpg'").get()).toEqual({ moderation: "ok" });
    expect(block()).toMatchObject({ status: "overturned", objects: "restored", reviewed_by: "mod1" });
    expect(penalty(b.penalty_id!).reversed_at).toBe(NOW + 1);
    expect(env.jobs).toContainEqual({ type: "media.hold", blockId: b.id });
    expect(env.jobs).toContainEqual({ type: "search.index", postId: "r1" });
    expect(notices()).toEqual([`ann:content_restored:${b.penalty_id}`]);
    // Decided once
    await expect(reviewBlock(as("mod2"), "mod2", b.id, "confirm")).rejects.toMatchObject({ code: "conflict" });
  });

  it("puts back posts, library Stories and avatars of an unclaimed upload", async () => {
    upload("u/ann/face.jpg", "ann");
    env.content.prepare("INSERT INTO posts (id, author_id, media, created_at, updated_at) VALUES ('p1', 'mira', ?, 0, 0)").run(JSON.stringify([{ key: "u/ann/face.jpg", kind: "image" }]));
    env.content.prepare("INSERT INTO stories (id, author_id, media, expires_at, created_at) VALUES ('s1', 'ann', ?, ?, 0)").run(JSON.stringify({ key: "u/ann/face.jpg", kind: "image" }), NOW + DAY);
    await takeDownMedia(as(null), "u/ann/face.jpg", ["hate"]);
    expect(postStatus("p1")).toBe("removed");
    expect(env.content.prepare("SELECT removed_at FROM stories WHERE id = 's1'").get()).toEqual({ removed_at: NOW });
    expect(env.core.prepare("SELECT avatar_key FROM accounts WHERE id = 'mira'").get()).toEqual({ avatar_key: null });

    await reviewBlock(as("mod1"), "mod1", block().id, "overturn");
    expect(postStatus("p1")).toBe("published");
    expect(env.content.prepare("SELECT removed_at FROM stories WHERE id = 's1'").get()).toEqual({ removed_at: null });
    expect(env.core.prepare("SELECT avatar_key FROM accounts WHERE id = 'mira'").get()).toEqual({ avatar_key: "u/ann/face.jpg" });
  });

  it("keeps a chat image out of its message until overturned, and returns a library asset", async () => {
    upload("u/ann/chat.jpg", "ann", "message:dm-1:m1");
    await takeDownMedia(as(null), "u/ann/chat.jpg", ["hate"]);
    expect(await reviewBlock(as("mod1"), "mod1", block().id, "overturn")).toEqual({ message: { conversationId: "dm-1", messageId: "m1", key: "u/ann/chat.jpg" } });

    upload("u/mira/lib.jpg", "mira", "asset:x");
    env.core.prepare("INSERT INTO character_assets (id, character_id, media_key, kind, tags, created_at) VALUES ('a1', 'mira', 'u/mira/lib.jpg', 'image', 'beach', 5)").run();
    await takeDownMedia(as(null, NOW + 1), "u/mira/lib.jpg", ["hate"]);
    expect(await chat.pickAsset(as(null), "mira", "bo", "image", "beach")).toBeNull();
    await reviewBlock(as("mod1"), "mod1", block().id, "overturn");
    expect(await chat.pickAsset(as(null), "mira", "bo", "image", "beach")).toMatchObject({ id: "a1", key: "u/mira/lib.jpg" });
  });

  it("confirming deletes the held file; a later appeal reversal clears the record but cannot bring it back", async () => {
    env.content.prepare("INSERT INTO posts (id, author_id, media, created_at, updated_at) VALUES ('p1', 'bo', '[]', 0, 0)").run();
    upload("u/bo/a.jpg", "bo", "post:p1");
    await takeDownMedia(as(null), "u/bo/a.jpg", ["hate"]);
    const b = block();
    env.jobs.length = 0;
    await reviewBlock(as("mod1"), "mod1", b.id, "confirm");
    expect(block()).toMatchObject({ status: "confirmed", objects: "deleted" });
    expect(env.jobs).toEqual([{ type: "media.hold", blockId: b.id }]);
    expect(penalty(b.penalty_id!).reversed_at).toBeNull();

    const appeal = await fileAppeal(as("bo"), "bo", b.penalty_id!, "That is my cat");
    await decideAppeal(as("mod2"), "mod2", appeal.appeal!.id, "reversed", null);
    expect(penalty(b.penalty_id!).reversed_at).toBe(NOW);
    expect(block()).toMatchObject({ status: "overturned", objects: "deleted" });
    expect(postStatus("p1")).toBe("removed");
  });

  it("holds the file while an appeal is open, and the appeal decides it", async () => {
    env.content.prepare("INSERT INTO posts (id, author_id, media, created_at, updated_at) VALUES ('p1', 'bo', '[]', 0, 0), ('p2', 'bo', '[]', 0, 0)").run();
    upload("u/bo/a.jpg", "bo", "post:p1");
    upload("u/bo/b.jpg", "bo", "post:p2");
    await takeDownMedia(as(null), "u/bo/a.jpg", ["hate"]);
    const first = block();
    await takeDownMedia(as(null, NOW + 1), "u/bo/b.jpg", ["hate"]);
    const second = block();

    // Confirmed while appealed: the file stays until the appeal is decided; reversed, it comes back
    const a1 = await fileAppeal(as("bo"), "bo", first.penalty_id!, "fine");
    await reviewBlock(as("mod1"), "mod1", first.id, "confirm");
    expect(env.content.prepare("SELECT objects FROM moderation_blocks WHERE id = ?").get(first.id)).toEqual({ objects: "held" });
    const r = await decideAppeal(as("mod2"), "mod2", a1.appeal!.id, "reversed", null);
    expect(r.restoreMessage).toBeNull();
    expect(env.content.prepare("SELECT status, objects FROM moderation_blocks WHERE id = ?").get(first.id)).toEqual({ status: "overturned", objects: "restored" });
    expect(postStatus("p1")).toBe("published");

    // Pending and appealed: upholding confirms the block and deletes the file
    const a2 = await fileAppeal(as("bo"), "bo", second.penalty_id!, "fine too");
    await decideAppeal(as("mod2"), "mod2", a2.appeal!.id, "upheld", null);
    expect(env.content.prepare("SELECT status, objects, reviewed_by FROM moderation_blocks WHERE id = ?").get(second.id)).toEqual({ status: "confirmed", objects: "deleted", reviewed_by: "mod2" });
    expect(postStatus("p2")).toBe("removed");
  });

  it("overturning closes an open appeal as reversed", async () => {
    env.content.prepare("INSERT INTO posts (id, author_id, media, created_at, updated_at) VALUES ('p1', 'bo', '[]', 0, 0)").run();
    upload("u/bo/a.jpg", "bo", "post:p1");
    await takeDownMedia(as(null), "u/bo/a.jpg", ["hate"]);
    const b = block();
    await fileAppeal(as("bo"), "bo", b.penalty_id!, "fine");
    await reviewBlock(as("mod1"), "mod1", b.id, "overturn");
    expect(env.core.prepare("SELECT status, decided_by FROM appeals").get()).toEqual({ status: "reversed", decided_by: "mod1" });
  });

  it("deletes files nobody reviewed after moderation.quarantine_days, except while an appeal is open", async () => {
    env.config["moderation.quarantine_days"] = 30;
    upload("u/bo/a.jpg", "bo");
    upload("u/bo/b.jpg", "bo");
    await takeDownMedia(as(null), "u/bo/a.jpg", ["hate"]);
    const a = block();
    await takeDownMedia(as(null, NOW + 1), "u/bo/b.jpg", ["hate"]);
    const b = block();
    await fileAppeal(as("bo"), "bo", b.penalty_id!, "fine");
    expect(await expireQuarantine(as(null, NOW + 29 * DAY))).toBe(0);
    env.jobs.length = 0;
    expect(await expireQuarantine(as(null, NOW + 31 * DAY))).toBe(1);
    expect(env.jobs).toEqual([{ type: "media.hold", blockId: a.id }]);
    expect(env.content.prepare("SELECT id, objects FROM moderation_blocks ORDER BY id").all()).toEqual([
      { id: a.id, objects: "deleted" },
      { id: b.id, objects: "held" },
    ]);
    // Still reviewable, but the item no longer comes back
    await reviewBlock(as("mod1"), "mod1", a.id, "overturn");
    expect(penalty(a.penalty_id!).reversed_at).toBe(NOW);
    expect(env.content.prepare("SELECT moderation FROM media WHERE key = 'u/bo/a.jpg'").get()).toEqual({ moderation: "blocked" });
  });
});

describe("other AI blocks under review", () => {
  it("a blocked AI picture joins its generation for free when released", async () => {
    env.core.prepare("INSERT INTO ai_generations (id, account_id, prompt, aspect, count, points, refunded, status, items, created_at) VALUES ('g1', 'bo', 'x', '1:1', 1, 3, 3, 'failed', '[]', 0)").run();
    await holdGenerated(as(null), { generationId: "g1", ownerId: "bo", item: { key: "u/bo/gen-1.jpg", width: 8, height: 8 }, bytes: 10 }, ["hate"]);
    const b = block();
    expect(b).toMatchObject({ status: "pending", objects: "held", penalty_id: null });
    expect(env.core.prepare("SELECT COUNT(*) AS n FROM account_penalties").get()).toEqual({ n: 0 });
    env.jobs.length = 0;
    await reviewBlock(as("mod1"), "mod1", b.id, "overturn");
    expect(env.core.prepare("SELECT status, items, refunded FROM ai_generations WHERE id = 'g1'").get()).toEqual({ status: "done", items: JSON.stringify([{ key: "u/bo/gen-1.jpg", width: 8, height: 8 }]), refunded: 3 });
    expect(env.content.prepare("SELECT moderation FROM media WHERE key = 'u/bo/gen-1.jpg'").get()).toEqual({ moderation: "ok" });
    expect(notices()).toEqual(["bo:ai_images_restored:g1"]);
  });

  it("a post's text block is restored and its scan report dismissed", async () => {
    const id = await posts.create(as("bo"), "bo", { authorId: "bo", text: "hello", media: [], nsfw: false });
    await posts.applyScan(as(null), id, ["hate"]);
    expect(postStatus(id)).toBe("removed");
    const b = block();
    expect((await blocks(as("mod1"), "pending", undefined, 10)).items).toMatchObject([{ id: b.id, subject: "post", excerpt: "hello", preview_url: null }]);
    await reviewBlock(as("mod1"), "mod1", b.id, "overturn");
    expect(postStatus(id)).toBe("published");
    expect(env.content.prepare("SELECT status FROM reports WHERE subject = 'post' AND subject_id = ?").get(id)).toEqual({ status: "dismissed" });
  });

  it("an episode taken down for its poster comes back on overturn, its poster from quarantine", async () => {
    env.content.prepare("INSERT INTO series (id, owner_id, lead_id, title, status, created_at, updated_at) VALUES ('s1', 'bo', 'bo', 'S', 'ongoing', 0, 0)").run();
    env.content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, status, hls_key, poster_key, created_at) VALUES ('e1', 's1', 1, 'E', 'src', 'published', 'hls', 'e/e1/poster.jpg', 0)").run();
    await takeDownEpisode(as(null), "e1", ["hate"]);
    const b = block();
    expect(b).toMatchObject({ status: "pending", objects: "held" });
    expect(await heldObjects(as(null), b.id)).toEqual({ state: "held", keys: [], prefixes: [], privateKeys: ["e/e1/poster.jpg"] });
    expect(env.jobs).toContainEqual({ type: "media.hold", blockId: b.id });
    expect((await blocks(as("mod1"), "pending", undefined, 10)).items).toMatchObject([{ id: b.id, held: true, preview_url: "https://m.test/q/e/e1/poster.jpg" }]);
    await reviewBlock(as("mod1"), "mod1", b.id, "overturn");
    expect(env.content.prepare("SELECT status, poster_moderation, poster_key FROM episodes WHERE id = 'e1'").get()).toEqual({ status: "published", poster_moderation: "ok", poster_key: "e/e1/poster.jpg" });
    expect(block().objects).toBe("restored");
    expect(env.content.prepare("SELECT status FROM reports WHERE subject = 'episode'").get()).toEqual({ status: "dismissed" });
  });

  it("a picture released while its job still runs joins the results when the job finishes", async () => {
    env.core.prepare("INSERT INTO ai_generations (id, account_id, prompt, aspect, count, points, status, items, created_at) VALUES ('g1', 'bo', 'x', '1:1', 2, 6, 'running', '[]', 0)").run();
    await holdGenerated(as(null), { generationId: "g1", ownerId: "bo", item: { key: "u/bo/gen-1.jpg", width: 8, height: 8 }, bytes: 10 }, ["hate"]);
    await reviewBlock(as("mod1"), "mod1", block().id, "overturn");
    expect(env.core.prepare("SELECT status FROM ai_generations WHERE id = 'g1'").get()).toEqual({ status: "running" });
    env.jobs.length = 0;
    await finish(as(null), "g1", [{ key: "u/bo/gen-2.jpg", width: 8, height: 8 }]);
    const g = env.core.prepare("SELECT status, items, refunded FROM ai_generations WHERE id = 'g1'").get() as { status: string; items: string; refunded: number };
    expect(g.status).toBe("done");
    expect((JSON.parse(g.items) as Array<{ key: string }>).map((i) => i.key).sort()).toEqual(["u/bo/gen-1.jpg", "u/bo/gen-2.jpg"]);
    // The released picture was blocked when the job ended, so it is refunded like any blocked one
    expect(g.refunded).toBe(3);
    expect(notices()).toEqual(["bo:ai_images_ready:g1"]);
  });

  it("an episode poster deleted before the overturn leaves the episode without one", async () => {
    env.content.prepare("INSERT INTO series (id, owner_id, lead_id, title, status, created_at, updated_at) VALUES ('s1', 'bo', 'bo', 'S', 'ongoing', 0, 0)").run();
    env.content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, status, hls_key, poster_key, created_at) VALUES ('e1', 's1', 1, 'E', 'src', 'published', 'hls', 'e/e1/poster.jpg', 0)").run();
    await takeDownEpisode(as(null), "e1", ["hate"]);
    const b = block();
    await reviewBlock(as("mod1"), "mod1", b.id, "confirm");
    expect(block().objects).toBe("deleted");
    const appeal = await fileAppeal(as("bo"), "bo", b.penalty_id!, "it is fine");
    await decideAppeal(as("mod2"), "mod2", appeal.appeal!.id, "reversed", null);
    expect(env.content.prepare("SELECT status, poster_moderation, poster_key FROM episodes WHERE id = 'e1'").get()).toEqual({ status: "published", poster_moderation: "ok", poster_key: null });
  });

  it("an episode poster with a label never kept is deleted at once", async () => {
    env.content.prepare("INSERT INTO series (id, owner_id, lead_id, title, status, created_at, updated_at) VALUES ('s1', 'bo', 'bo', 'S', 'ongoing', 0, 0)").run();
    env.content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, status, hls_key, poster_key, created_at) VALUES ('e1', 's1', 1, 'E', 'src', 'published', 'hls', 'e/e1/poster.jpg', 0)").run();
    await takeDownEpisode(as(null), "e1", ["child_sexual_exploitation"]);
    expect(await heldObjects(as(null), block().id)).toEqual({ state: "deleted", keys: [], prefixes: [], privateKeys: ["e/e1/poster.jpg"] });
  });
});

describe("the reports queue and AI blocks", () => {
  it("restoring an AI-blocked post from the queue overturns its pending block", async () => {
    const id = await posts.create(as("bo"), "bo", { authorId: "bo", text: "hello", media: [], nsfw: false });
    await posts.applyScan(as(null), id, ["hate"]);
    const b = block();
    await setRemoved(as("mod1"), "post", id, false);
    expect(postStatus(id)).toBe("published");
    expect(block()).toMatchObject({ status: "overturned", reviewed_by: "mod1" });
    expect(penalty(b.penalty_id!).reversed_at).toBe(NOW);
    expect(env.content.prepare("SELECT status FROM reports WHERE subject = 'post' AND subject_id = ?").get(id)).toEqual({ status: "dismissed" });
  });

  it("shows a quarantined upload through its signed link", async () => {
    env.content.prepare("INSERT INTO posts (id, author_id, media, created_at, updated_at) VALUES ('p1', 'bo', ?, 0, 0)").run(JSON.stringify([{ key: "u/bo/a.jpg", kind: "image" }]));
    upload("u/bo/a.jpg", "bo", "post:p1");
    await takeDownMedia(as(null), "u/bo/a.jpg", ["hate"]);
    env.content.prepare("INSERT INTO reports (id, reporter_id, subject, subject_id, reason, created_at) VALUES ('r1', 'ann', 'post', 'p1', 'hate', 0)").run();
    expect((await queue(as("mod1"), undefined, 10)).items[0]?.target).toMatchObject({ mediaUrl: "https://m.test/q/u/bo/a.jpg", removed: true });
    await reviewBlock(as("mod1"), "mod1", block().id, "confirm");
    expect((await queue(as("mod1"), undefined, 10)).items[0]?.target).toMatchObject({ mediaUrl: "https://m.test/u/bo/a.jpg" });
  });
});

describe("automatic spam rate limits follow their blocks", () => {
  const restricted = () => (env.core.prepare("SELECT restricted_until FROM accounts WHERE id = 'bo'").get() as { restricted_until: number | null }).restricted_until;
  const autoLimit = () => env.core.prepare("SELECT reversed_at FROM account_penalties WHERE kind = 'restrict'").get() as { reversed_at: number | null };

  async function spamPosts(n: number): Promise<string[]> {
    env.config["antispam.auto_restrict_after"] = 2;
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = await posts.create(as("bo", NOW + i), "bo", { authorId: "bo", text: `buy now ${i}`, media: [], nsfw: false });
      await posts.applyScan(as(null, NOW + i), id, ["spam"]);
      ids.push(id);
    }
    return ids;
  }
  const blockOf = (postId: string) => env.content.prepare("SELECT id, penalty_id FROM moderation_blocks WHERE subject_id = ?").get(postId) as { id: string; penalty_id: string };

  it("an overturn lifts the limit when the blocks left no longer reach the threshold", async () => {
    const [a] = await spamPosts(2);
    expect(restricted()).toBeGreaterThan(NOW);
    await reviewBlock(as("mod1", NOW + 10), "mod1", blockOf(a!).id, "overturn");
    expect(restricted()).toBeNull();
    expect(autoLimit().reversed_at).toBe(NOW + 10);
  });

  it("stays while other blocks keep the count over, and an appeal reversal lifts it the same way", async () => {
    const [a, b] = await spamPosts(3);
    await reviewBlock(as("mod1", NOW + 10), "mod1", blockOf(a!).id, "overturn");
    expect(restricted()).toBeGreaterThan(NOW);
    const appeal = await fileAppeal(as("bo", NOW + 11), "bo", blockOf(b!).penalty_id, "not spam");
    await decideAppeal(as("mod2", NOW + 12), "mod2", appeal.appeal!.id, "reversed", null);
    expect(restricted()).toBeNull();
  });
});

