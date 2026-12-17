import { beforeEach, describe, expect, it } from "vitest";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import { block } from "../graph/index.ts";
import { takeDownMedia } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import * as topics from "../topics/index.ts";
import { extractMentions } from "./mentions.ts";
import * as posts from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
let clock: number;

const ctx = (viewer: string | null): Ctx => testCtx(env, viewer ? { id: viewer, tier: 0 } : null, ++clock);

function upload(owner: string, n: number) {
  const key = `u/${owner}/${n}.jpg`;
  env.content.prepare("INSERT INTO media (key, owner_id, kind, created_at) VALUES (?, ?, 'image', 0)").run(key, owner);
  return { key, kind: "image" as const, width: 800, height: 600 };
}

const say = (author: string, text: string, extra: Partial<posts.CreatePostInput> = {}) => posts.create(ctx(author), author, { authorId: author, text, media: [], nsfw: false, ...extra });
const ids = (list: Array<{ id: string }>) => list.map((p) => p.id);
const ref = (key: string) => (env.content.prepare("SELECT ref FROM media WHERE key = ?").get(key) as { ref: string | null }).ref;
const status = (id: string) => (env.content.prepare("SELECT status FROM posts WHERE id = ?").get(id) as { status: string }).status;
const mentions = () => env.jobs.filter((j) => j.type === "notify" && j.kind === "mention").map((j) => (j as { accountId: string }).accountId).sort();

beforeEach(() => {
  env = testEnv();
  clock = NOW;
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, is_private, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 'active', 0, 0)");
  for (const id of ["alice", "bobby", "carol", "dave"]) add.run(id, "human", id, id, null);
  add.run("mira", "character", "mira", "Mira", "alice");
  // bobby follows alice and mira; carol follows nobody
  const follow = env.core.prepare("INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, 0)");
  follow.run("bobby", "alice");
  follow.run("bobby", "mira");
});

describe("post audience", () => {
  it("shows followers-only posts to followers and managers, only-me posts to managers", async () => {
    const pub = await say("mira", "open #film");
    const fol = await say("mira", "friends #film", { visibility: "followers" });
    const me = await say("mira", "diary #film", { visibility: "private" });
    for (const id of [pub, fol, me]) await topics.indexPost(ctx(null), id, "#film");
    const all = [pub, fol, me];

    expect(ids(await posts.hydrate(ctx("carol"), all))).toEqual([pub]);
    expect(ids(await posts.hydrate(ctx("bobby"), all))).toEqual([pub, fol]);
    expect(ids(await posts.hydrate(ctx("alice"), all))).toEqual(all);
    expect(ids(await posts.hydrate(ctx(null), all))).toEqual([pub]);

    expect(ids((await posts.byAuthor(ctx("carol"), "mira", undefined, 10)).items)).toEqual([pub]);
    expect(ids((await posts.byAuthor(ctx("bobby"), "mira", undefined, 10)).items)).toEqual([fol, pub]);
    expect(ids((await posts.byAuthor(ctx("alice"), "mira", undefined, 10)).items)).toEqual([me, fol, pub]);

    // Public lists only ever carry public posts, whoever looks.
    expect(ids((await topics.latestPosts(ctx("alice"), "film", undefined, 10)).items)).toEqual([pub]);
    await expect(posts.like(ctx("carol"), "carol", fol, true)).rejects.toMatchObject({ code: "not_found" });
    await expect(posts.detail(ctx("bobby"), me)).rejects.toMatchObject({ code: "not_found" });
  });

  it("gives replies their parent's audience, checked against the parent's author", async () => {
    const fol = await say("alice", "friends", { visibility: "followers" });
    await expect(say("carol", "hi", { replyTo: fol })).rejects.toMatchObject({ code: "not_found" });
    const reply = await say("bobby", "hello", { replyTo: fol, visibility: "public" });
    expect((env.content.prepare("SELECT visibility FROM posts WHERE id = ?").get(reply) as { visibility: string }).visibility).toBe("followers");
    await posts.like(ctx("bobby"), "bobby", reply, true);
    // carol follows nobody: neither the post nor the reply shows, even in bobby's public likes list
    expect(ids((await posts.likedBy(ctx("carol"), "bobby", undefined, 10)).items)).toEqual([]);
    expect(ids((await posts.likedBy(ctx("alice"), "bobby", undefined, 10)).items)).toEqual([reply]);

    // Widening the post widens its replies.
    await posts.setVisibility(ctx("alice"), "alice", fol, "public");
    expect(ids((await posts.likedBy(ctx("carol"), "bobby", undefined, 10)).items)).toEqual([reply]);
  });
});

describe("mentions", () => {
  it("parses handles, not emails or partial words", () => {
    expect(extractMentions("hi @Bobby and @carol_x, mail a@dave.com @ab @bobby")).toEqual(["bobby", "carol_x"]);
  });

  it("notifies mentioned accounts that can see the post", async () => {
    await block(ctx("alice"), "alice", "dave", "block");
    await say("alice", "hey @bobby @carol @dave @alice @nobody");
    expect(mentions()).toEqual(["bobby", "carol"]);
    env.jobs.length = 0;
    await say("alice", "hey @bobby @carol", { visibility: "followers" });
    expect(mentions()).toEqual(["bobby"]);
    env.jobs.length = 0;
    await say("alice", "hey @bobby", { visibility: "private" });
    // Drafts notify only when published.
    const d = await say("alice", "later @carol", { draft: true });
    expect(mentions()).toEqual([]);
    await posts.release(ctx("alice"), "alice", d, false);
    expect(mentions()).toEqual(["carol"]);
  });
});

describe("who can @mention me", () => {
  it("leaves out accounts whose policy does not let the author mention them, in notifications and the picker", async () => {
    const policy = env.core.prepare("UPDATE accounts SET mention_policy = ? WHERE id = ?");
    policy.run("nobody", "carol");
    policy.run("following", "bobby");
    policy.run("following", "dave");
    // bobby follows alice; dave follows nobody
    await say("alice", "hey @bobby @carol @dave");
    expect(mentions()).toEqual(["bobby"]);
    const picked = async (q: string) => (await accounts.search(ctx("alice"), q, undefined, 10, { mention: true })).map((a) => a.id);
    expect(await picked("@bobby")).toEqual(["bobby"]);
    expect(await picked("@carol")).toEqual([]);
    expect(await picked("@dave")).toEqual([]);
    // Only "@" typed: who the viewer follows first, then popular accounts, never themselves or someone who refuses
    expect(await picked("@")).toEqual(["bobby"]);
    policy.run("everyone", "dave");
    env.core.prepare("INSERT INTO follows (follower_id, followee_id, created_at) VALUES ('alice', 'dave', 1)").run();
    expect(await picked("@")).toEqual(["dave", "bobby"]);
    policy.run("following", "dave");
    expect((await accounts.search(ctx("alice"), "@carol", undefined, 10)).map((a) => a.id)).toEqual(["carol"]);
    expect([...(await accounts.mentionable(ctx("alice"), "alice", ["bobby", "carol", "dave", "mira"]))].sort()).toEqual(["bobby", "mira"]);
  });
});

describe("queued post pictures", () => {
  const picture = (owner: string, key: string) => {
    env.content.prepare("INSERT INTO media (key, owner_id, kind, status, moderation, width, height, created_at) VALUES (?, ?, 'image', 'ready', 'ok', 4, 5, 0)").run(key, owner);
    return key;
  };

  it("swaps a Character's queued picture for one of its unused pictures, edited by its owner", async () => {
    const old = picture("mira", "u/mira/gen-1.jpg");
    const id = await posts.createGenerated(ctx(null), "mira", { text: "pier", nsfw: false, review: true, media: [{ key: old, kind: "image", width: 4, height: 5 }] });
    const next = picture("mira", "u/mira/gen-2.jpg");
    await expect(posts.updateQueued(ctx("alice"), "alice", id, { pictureKey: picture("alice", "u/alice/1.jpg") })).rejects.toMatchObject({ code: "forbidden" });
    await posts.updateQueued(ctx("alice"), "alice", id, { pictureKey: next });
    expect((await posts.queueItem(ctx("alice"), "alice", id)).media.map((m) => m.url)).toEqual(["https://m.test/u/mira/gen-2.jpg"]);
    expect([ref(old), ref(next)]).toEqual([null, `post:${id}`]);
    await expect(posts.queueItem(ctx("carol"), "carol", id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("puts a regenerated picture in, or marks the run failed; one run at a time", async () => {
    const old = picture("mira", "u/mira/gen-1.jpg");
    const id = await posts.createGenerated(ctx(null), "mira", { text: "pier", nsfw: false, review: true, media: [{ key: old, kind: "image", width: 4, height: 5 }] });
    expect(await posts.markRepicture(ctx(null), id)).toBe(true);
    expect(await posts.markRepicture(ctx(null), id)).toBe(false);
    expect((await posts.queueItem(ctx("alice"), "alice", id)).picture).toBe("generating");
    const fresh = picture("mira", "u/mira/gen-3.jpg");
    await posts.setGeneratedPicture(ctx(null), id, { key: fresh, kind: "image", width: 4, height: 5 });
    const item = await posts.queueItem(ctx("alice"), "alice", id);
    expect([item.picture, item.media.map((m) => m.url)]).toEqual([null, ["https://m.test/u/mira/gen-3.jpg"]]);
    expect([ref(old), ref(fresh)]).toEqual([null, `post:${id}`]);
    await posts.markRepicture(ctx(null), id);
    await posts.setGeneratedPicture(ctx(null), id, null);
    expect((await posts.queueItem(ctx("alice"), "alice", id)).picture).toBe("failed");
  });
});

describe("reposts", () => {
  it("adds a feed entry, counts once, notifies, and can be undone", async () => {
    const p = await say("alice", "hello");
    env.jobs.length = 0;
    await posts.repost(ctx("bobby"), "bobby", p, true);
    await posts.repost(ctx("bobby"), "bobby", p, true);
    expect(env.bumps).toEqual([[p, "reposts", 1]]);
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "alice", kind: "repost", actorId: "bobby", subjectId: p });
    const fan = env.jobs.find((j) => j.type === "fanout.post") as { postId: string };

    const [entry] = await posts.hydrate(ctx("carol"), [fan.postId]);
    expect(entry).toMatchObject({ id: p, repostedBy: { id: "bobby" } });
    expect((await posts.byAuthor(ctx("carol"), "bobby", undefined, 10)).items.map((x) => [x.id, x.repostedBy?.id])).toEqual([[p, "bobby"]]);
    expect((await posts.detail(ctx("bobby"), p)).viewer.reposted).toBe(true);

    await posts.repost(ctx("bobby"), "bobby", p, false);
    await posts.repost(ctx("bobby"), "bobby", p, false);
    expect(env.bumps).toEqual([[p, "reposts", 1], [p, "reposts", -1]]);
    expect(await posts.hydrate(ctx("carol"), [fan.postId])).toEqual([]);
    // Reposting again after an undo works.
    await posts.repost(ctx("bobby"), "bobby", p, true);
    expect((await posts.detail(ctx("bobby"), p)).viewer.reposted).toBe(true);
  });

  it("refuses posts that are not public", async () => {
    const fol = await say("alice", "friends", { visibility: "followers" });
    await expect(posts.repost(ctx("bobby"), "bobby", fol, true)).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("the posts above a reply", () => {
  it("come first to last, keep the place of one that is gone, and follow the viewer's access", async () => {
    const root = await say("alice", "root");
    const a = await say("bobby", "first", { replyTo: root });
    const b = await say("carol", "second", { replyTo: a });
    const leaf = await say("dave", "third", { replyTo: b });
    const above = async (viewer: string | null, id: string) => (await posts.withParents(ctx(viewer), await posts.detail(ctx(viewer), id))).parents?.map((p) => ("unavailable" in p ? "gone" : p.text));
    expect(await above(null, leaf)).toEqual(["root", "first", "second"]);
    expect(await above(null, root)).toBeUndefined();
    await block(ctx("dave"), "dave", "bobby", "block");
    expect(await above("dave", leaf)).toEqual(["root", "gone", "second"]);
    await posts.remove(ctx("carol"), "carol", b);
    expect(await above(null, leaf)).toEqual(["root", "first", "gone"]);
  });
});

describe("images and drafts", () => {
  it("claims the actor's own images for the post", async () => {
    const a = upload("alice", 1);
    const id = await say("alice", "", { media: [a] });
    expect(ref(a.key)).toBe(`post:${id}`);
    expect(env.content.prepare("SELECT key FROM image_scan_queue").all()).toEqual([{ key: a.key }]);
    expect(env.jobs).not.toContainEqual({ type: "moderation.scan", subject: "media", id: a.key });
    await expect(say("alice", "again", { media: [a] })).rejects.toMatchObject({ code: "media_in_use" });
    await expect(say("bobby", "theirs", { media: [upload("alice", 2)] })).rejects.toMatchObject({ code: "forbidden" });
    await expect(say("alice", "video", { media: [{ ...upload("alice", 3), kind: "video" }] })).rejects.toMatchObject({ code: "bad_request" });
    // A reply with an image (image comment)
    const b = upload("bobby", 1);
    const reply = await say("bobby", "", { replyTo: id, media: [b] });
    expect((await posts.detail(ctx("carol"), reply)).media).toHaveLength(1);
  });

  it("takes down the post when its image is blocked", async () => {
    const p = await say("alice", "parent");
    const b = upload("bobby", 1);
    const reply = await say("bobby", "look", { replyTo: p, media: [b] });
    env.content.prepare("UPDATE posts SET replies = 1 WHERE id = ?").run(p);
    await takeDownMedia(ctx(null), b.key, ["S1"]);
    expect(status(reply)).toBe("removed");
    expect((env.content.prepare("SELECT replies FROM posts WHERE id = ?").get(p) as { replies: number }).replies).toBe(0);
  });

  it("saves, resumes, edits and publishes a draft", async () => {
    const a = upload("alice", 1);
    const b = upload("alice", 2);
    const id = await say("alice", "draft", { media: [a], draft: true, visibility: "followers", location: " Lisbon " });
    const d = await posts.draft(ctx("alice"), "alice", id);
    expect(d).toMatchObject({ status: "draft", visibility: "followers", location: "Lisbon", publishAt: null });
    expect(d.media.map((m) => m.key)).toEqual([a.key]);
    await expect(posts.draft(ctx("bobby"), "bobby", id)).rejects.toMatchObject({ code: "forbidden" });

    await posts.updateQueued(ctx("alice"), "alice", id, { media: [b], visibility: "public", location: null, publishAt: clock + 3600_000 });
    expect(ref(a.key)).toBeNull();
    expect(ref(b.key)).toBe(`post:${id}`);
    expect(await posts.release(ctx("alice"), "alice", id, false)).toBe("scheduled");
    expect((await posts.queue(ctx("alice"), ["alice"], "scheduled", undefined, 10)).items.map((x) => x.id)).toEqual([id]);

    await posts.updateQueued(ctx("alice"), "alice", id, { publishAt: null });
    expect(await posts.release(ctx("alice"), "alice", id, false)).toBe("published");
    expect(ids(await posts.hydrate(ctx("carol"), [id]))).toEqual([id]);
  });

  it("gives a deleted draft's images back", async () => {
    const a = upload("alice", 1);
    const id = await say("alice", "draft", { media: [a], draft: true });
    await posts.remove(ctx("alice"), "alice", id);
    expect(ref(a.key)).toBeNull();
  });
});

describe("tips", () => {
  it("needs the author in the creator program and is not for managers", async () => {
    const p = await say("mira", "hello");
    env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES ('bobby', 100, 0)").run();
    expect((await posts.detail(ctx("bobby"), p)).tippable).toBe(false);
    await expect(posts.tip(ctx("bobby"), "bobby", p, 10, null, "k1")).rejects.toMatchObject({ code: "creator_program_required" });
    env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at) VALUES ('mira', 'approved', 0)").run();
    expect((await posts.detail(ctx("bobby"), p)).tippable).toBe(true);
    expect((await posts.detail(ctx("alice"), p)).tippable).toBe(false);
    const t = await posts.tip(ctx("bobby"), "bobby", p, 10, null, "k1");
    expect(await posts.tip(ctx("bobby"), "bobby", p, 10, null, "k1")).toBe(t);
    await expect(posts.tip(ctx("alice"), "alice", p, 10, null, "k2")).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("topic picker", () => {
  it("finds topics by prefix, most used first, without blocked ones", async () => {
    const ins = env.content.prepare("INSERT INTO topics (tag, posts, last_post_at, blocked_at) VALUES (?, ?, 0, ?)");
    ins.run("Film", 3, null);
    ins.run("filmmaking", 9, null);
    ins.run("filmbanned", 50, 1);
    ins.run("photo", 99, null);
    expect((await topics.search(ctx(null), "#fil", 5)).map((x) => x.tag)).toEqual(["filmmaking", "Film"]);
  });
});

describe("quotes", () => {
  it("embeds the quoted post, or marks it unavailable to viewers who may not see it", async () => {
    const orig = await say("alice", "original");
    const q = await say("carol", "look", { quoteOf: orig });
    expect((await posts.hydrate(ctx("bobby"), [q]))[0]?.quote).toMatchObject({ id: orig, unavailable: false, text: "original", author: { id: "alice" } });

    // Narrowed to followers after it was quoted: carol's own followers who do not follow alice lose it.
    await posts.setVisibility(ctx("alice"), "alice", orig, "followers");
    expect((await posts.hydrate(ctx("dave"), [q]))[0]?.quote).toEqual({ id: orig, unavailable: true });
    expect((await posts.hydrate(ctx("bobby"), [q]))[0]?.quote).toMatchObject({ unavailable: false });

    await posts.setVisibility(ctx("alice"), "alice", orig, "public");
    await block(ctx("alice"), "alice", "dave", "block");
    expect((await posts.hydrate(ctx("dave"), [q]))[0]?.quote).toEqual({ id: orig, unavailable: true });

    await posts.remove(ctx("alice"), "alice", orig);
    expect((await posts.hydrate(ctx("bobby"), [q]))[0]?.quote).toEqual({ id: orig, unavailable: true });
  });
});

describe("mentions on edit", () => {
  it("notifies only the accounts the edit added", async () => {
    env.config.tiers = { "1": { editContent: true } };
    env.core.prepare("UPDATE accounts SET tier = 1 WHERE id = 'alice'").run();
    const p = await say("alice", "hi @bobby");
    env.jobs.length = 0;
    await posts.edit(ctx("alice"), "alice", p, "hi @bobby and @carol");
    expect(mentions()).toEqual(["carol"]);
    env.jobs.length = 0;
    await posts.edit(ctx("alice"), "alice", p, "hi @carol");
    expect(mentions()).toEqual([]);
  });
});

describe("who can reply", () => {
  it("admits the people the author follows or mentions, and the author's managers, down the whole thread", async () => {
    env.core.prepare("INSERT INTO follows (follower_id, followee_id, created_at) VALUES ('mira', 'carol', 0)").run();
    const fol = await say("mira", "followed only", { replyPolicy: "following" });
    await expect(say("bobby", "hi", { replyTo: fol })).rejects.toMatchObject({ code: "reply_restricted" });
    const r1 = await say("carol", "hi", { replyTo: fol, replyPolicy: "everyone" });
    // A reply carries the root's policy, and replying under it is gated by the root too
    expect((await posts.hydrate(ctx("bobby"), [r1]))[0]!.replyPolicy).toBe("following");
    await expect(say("bobby", "hey", { replyTo: r1 })).rejects.toMatchObject({ code: "reply_restricted" });
    await say("alice", "as the owner", { replyTo: r1 });
    expect((await posts.detail(ctx("bobby"), fol)).canReply).toBe(false);
    expect((await posts.detail(ctx("carol"), fol)).canReply).toBe(true);

    const men = await say("mira", "hey @dave", { replyPolicy: "mentioned" });
    await expect(say("carol", "hi", { replyTo: men })).rejects.toMatchObject({ code: "reply_restricted" });
    await say("dave", "hi", { replyTo: men });
    expect(await posts.canReply(ctx(null), men, "dave")).toBe(true);
  });
});
