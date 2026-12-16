import type { Job } from "@app/core";
import { beforeEach, describe, expect, it } from "vitest";
import * as commerce from "../commerce/index.ts";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import {
  answer,
  answers,
  answerText,
  applyAnswerScan,
  create,
  createHighlight,
  deleteHighlight,
  highlightReel,
  highlights,
  library,
  like,
  markReplied,
  markSeen,
  react,
  reel,
  remove,
  reorderHighlights,
  replyTarget,
  sweepExpired,
  tip,
  updateHighlight,
  viewers,
  vote,
} from "./index.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3600_000;
let env: TestEnv;
let content: TestEnv["content"];

const ctx = (viewer: string | null, now = NOW): Ctx => testCtx(env, viewer ? { id: viewer, tier: 1 } : null, now);
const count = (sql: string) => (content.prepare(sql).get() as { n: number }).n;

function upload(owner: string, n: number, kind: "image" | "video" = "image") {
  const key = `u/${owner}/${n}.${kind === "image" ? "jpg" : "mp4"}`;
  content.prepare("INSERT INTO media (key, owner_id, kind, created_at) VALUES (?, ?, ?, ?)").run(key, owner, kind, n);
  return { key, kind, width: 1080, height: 1920 };
}
const post = (n: number, at = NOW) => create(ctx("alice", at), "alice", { authorId: "alice", media: upload("alice", n), nsfw: false });

beforeEach(() => {
  env = testEnv({ tiers: { "1": { storiesPerDay: 20 } } });
  content = env.content;
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 0, 0)");
  add.run("alice", "human", "alice", "Alice", null);
  add.run("bob", "human", "bob", "Bob", null);
  add.run("carol", "human", "carol", "Carol", null);
});

describe("highlights", () => {
  it("keeps pinned Stories and their media through the sweep until the Highlight is deleted", async () => {
    const kept = await post(1);
    const gone = await post(2);
    const h = await createHighlight(ctx("alice"), "alice", { authorId: "alice", title: "Trips", storyIds: [kept] });
    const later = ctx(null, NOW + 49 * HOUR);
    expect(await sweepExpired(later)).toEqual({ purged: 1, more: false });
    expect(content.prepare("SELECT id FROM stories").all()).toEqual([{ id: kept }]);
    expect(content.prepare("SELECT key FROM media").all()).toEqual([{ key: "u/alice/1.jpg" }]);
    expect(gone).toBeTruthy();

    // Expired, but still played from the Highlight
    const r = await highlightReel(ctx("bob", NOW + 49 * HOUR), h);
    expect(r.items.map((s) => [s.id, s.seen])).toEqual([[kept, true]]);
    expect(r.highlight).toMatchObject({ title: "Trips", count: 1, cover: { url: "https://m.test/u/alice/1.jpg" } });
    expect((await reel(ctx("bob", NOW + 49 * HOUR), "alice")).items).toEqual([]);

    await deleteHighlight(ctx("alice"), "alice", h);
    expect(await sweepExpired(later)).toEqual({ purged: 1, more: false });
    expect(count("SELECT COUNT(*) AS n FROM stories")).toBe(0);
    expect(env.jobs.filter((j) => j.type === "media.delete").map((j) => (j as Extract<Job, { type: "media.delete" }>).keys)).toEqual([["u/alice/2.jpg"], ["u/alice/1.jpg"]]);
  });

  it("stays pinned while any Highlight holds the Story; removing the last Story deletes the Highlight", async () => {
    const s = await post(1);
    const a = await createHighlight(ctx("alice"), "alice", { authorId: "alice", title: "A", storyIds: [s] });
    const b = await createHighlight(ctx("alice"), "alice", { authorId: "alice", title: "B", storyIds: [s] });
    expect(content.prepare("SELECT pinned FROM stories").get()).toEqual({ pinned: 2 });
    await updateHighlight(ctx("alice"), "alice", a, { add: [], remove: [s] });
    expect(content.prepare("SELECT id FROM highlights").all()).toEqual([{ id: b }]);
    expect(content.prepare("SELECT pinned FROM stories").get()).toEqual({ pinned: 1 });
    expect(await sweepExpired(ctx(null, NOW + 49 * HOUR))).toEqual({ purged: 0, more: false });
  });

  it("lists Highlights in profile order with cover and count, newest first until reordered", async () => {
    const s1 = await post(1);
    const s2 = await post(2, NOW + 1);
    const a = await createHighlight(ctx("alice"), "alice", { authorId: "alice", title: "A", storyIds: [s1, s2], coverStoryId: s2 });
    const b = await createHighlight(ctx("alice"), "alice", { authorId: "alice", title: "B", storyIds: [s1] });
    expect((await highlights(ctx("bob"), "alice")).map((h) => [h.id, h.count, h.cover?.url])).toEqual([
      [b, 1, "https://m.test/u/alice/1.jpg"],
      [a, 2, "https://m.test/u/alice/2.jpg"],
    ]);
    await expect(reorderHighlights(ctx("alice"), "alice", "alice", [a])).rejects.toMatchObject({ code: "bad_request" });
    await expect(reorderHighlights(ctx("bob"), "bob", "alice", [a, b])).rejects.toMatchObject({ code: "forbidden" });
    await reorderHighlights(ctx("alice"), "alice", "alice", [a, b]);
    expect((await highlights(ctx("bob"), "alice")).map((h) => h.id)).toEqual([a, b]);

    // Deleting the cover Story falls back to the first one; the empty Highlight disappears with its last Story.
    await remove(ctx("alice"), "alice", s2);
    expect((await highlights(ctx("bob"), "alice")).map((h) => [h.count, h.cover?.url])).toEqual([
      [1, "https://m.test/u/alice/1.jpg"],
      [1, "https://m.test/u/alice/1.jpg"],
    ]);
    await remove(ctx("alice"), "alice", s1);
    expect(count("SELECT COUNT(*) AS n FROM highlights")).toBe(0);
  });

  it("only takes the author's own Stories and follows the reel's visibility", async () => {
    const mine = await post(1);
    const bobs = await create(ctx("bob"), "bob", { authorId: "bob", media: upload("bob", 1), nsfw: false });
    await expect(createHighlight(ctx("alice"), "alice", { authorId: "alice", title: "X", storyIds: [mine, bobs] })).rejects.toMatchObject({ code: "not_found" });
    await expect(createHighlight(ctx("bob"), "bob", { authorId: "alice", title: "X", storyIds: [mine] })).rejects.toMatchObject({ code: "forbidden" });
    const h = await createHighlight(ctx("alice"), "alice", { authorId: "alice", title: "X", storyIds: [mine] });
    env.core.prepare("UPDATE accounts SET is_private = 1 WHERE id = 'alice'").run();
    await expect(highlights(ctx("bob"), "alice")).rejects.toMatchObject({ code: "not_found" });
    await expect(highlightReel(ctx("bob"), h)).rejects.toMatchObject({ code: "not_found" });
    expect(await highlights(ctx("alice"), "alice")).toHaveLength(1);
  });
});

describe("overlays and polls", () => {
  it("stores overlays, resolves mentions and notifies the mentioned account", async () => {
    const id = await create(ctx("alice"), "alice", {
      authorId: "alice",
      media: upload("alice", 1),
      nsfw: false,
      overlays: [
        { type: "text", text: "hi", color: "#ffffff", background: false, x: 0.5, y: 0.2, scale: 1, rotation: 0 },
        { type: "mention", username: "@Bob", x: 0.5, y: 0.5, scale: 1, rotation: 0 },
      ],
    });
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "bob", kind: "story_mention", actorId: "alice", subjectId: id });
    env.core.prepare("UPDATE accounts SET username = 'bobby' WHERE id = 'bob'").run();
    const [s] = (await reel(ctx("carol"), "alice")).items;
    expect(s!.overlays).toEqual([
      { type: "text", text: "hi", color: "#ffffff", background: false, x: 0.5, y: 0.2, scale: 1, rotation: 0 },
      { type: "mention", username: "bobby", accountId: "bob", x: 0.5, y: 0.5, scale: 1, rotation: 0 },
    ]);
    await expect(
      create(ctx("alice"), "alice", { authorId: "alice", media: upload("alice", 2), nsfw: false, overlays: [{ type: "mention", username: "nobody", x: 0, y: 0, scale: 1, rotation: 0 }] }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("takes one vote per viewer and shows results to the owner and to voters only", async () => {
    const id = await create(ctx("alice"), "alice", {
      authorId: "alice",
      media: upload("alice", 1),
      nsfw: false,
      overlays: [{ type: "poll", question: "Tea or coffee?", options: ["Tea", "Coffee"], x: 0.5, y: 0.7, scale: 1, rotation: 0 }],
    });
    expect((await reel(ctx("bob"), "alice")).items[0]!.poll).toEqual({ counts: null, voted: null });
    expect(await vote(ctx("bob"), "bob", id, 1)).toEqual({ counts: [0, 1], voted: 1 });
    // A second vote does not count or change the first.
    expect(await vote(ctx("bob"), "bob", id, 0)).toEqual({ counts: [0, 1], voted: 1 });
    await vote(ctx("carol"), "carol", id, 0);
    expect((await reel(ctx("bob"), "alice")).items[0]!.poll).toEqual({ counts: [1, 1], voted: 1 });
    expect((await reel(ctx("alice"), "alice")).items[0]!.poll).toEqual({ counts: [1, 1], voted: null });
    await expect(vote(ctx("alice"), "alice", id, 0)).rejects.toMatchObject({ code: "bad_request" });
    await expect(vote(ctx("carol"), "carol", id, 2)).rejects.toMatchObject({ code: "bad_request" });
    // Voting counts as a view
    expect(content.prepare("SELECT views FROM stories").get()).toEqual({ views: 2 });
  });
});

describe("likes and replies", () => {
  it("counts likes once, shows liked and replied per viewer to the owner", async () => {
    const id = await post(1);
    await markSeen(ctx("bob"), "bob", id);
    await like(ctx("bob"), "bob", id, true);
    await like(ctx("bob"), "bob", id, true);
    await like(ctx("carol", NOW + 1), "carol", id, true);
    await like(ctx("carol", NOW + 1), "carol", id, false);
    await markReplied(ctx("carol", NOW + 1), "carol", id);
    expect(content.prepare("SELECT views, likes FROM stories").get()).toEqual({ views: 2, likes: 1 });
    const [s] = (await reel(ctx("alice"), "alice")).items;
    expect([s!.likes, s!.liked]).toEqual([1, false]);
    expect((await reel(ctx("bob"), "alice")).items[0]).toMatchObject({ liked: true, likes: null });
    const list = await viewers(ctx("alice"), "alice", id, undefined, 10);
    expect(list.items.map((v) => [v.account.id, v.liked, v.replied])).toEqual([
      ["carol", false, true],
      ["bob", true, false],
    ]);
  });

  it("refuses interactions on expired, hidden or own Stories", async () => {
    const id = await post(1);
    await expect(like(ctx("alice"), "alice", id, true)).rejects.toMatchObject({ code: "bad_request" });
    await expect(like(ctx("bob", NOW + 25 * HOUR), "bob", id, true)).rejects.toMatchObject({ code: "not_found" });
    env.core.prepare("INSERT INTO blocks (account_id, target_id, kind, created_at) VALUES ('alice', 'bob', 'block', 0)").run();
    await expect(replyTarget(ctx("bob"), "bob", id)).rejects.toMatchObject({ code: "not_found" });
    expect(await replyTarget(ctx("carol"), "carol", id)).toEqual({ authorId: "alice", preview: "https://m.test/u/alice/1.jpg", nsfw: false });
  });
});

describe("library", () => {
  it("offers ready, unclaimed, unblocked uploads newest first and reuses them without claiming", async () => {
    const ready = content.prepare("UPDATE media SET status = 'ready' WHERE key = ?");
    upload("alice", 1);
    upload("alice", 2);
    upload("alice", 3, "video");
    upload("alice", 4);
    for (const k of ["u/alice/1.jpg", "u/alice/2.jpg", "u/alice/4.jpg"]) ready.run(k);
    content.prepare("UPDATE media SET moderation = 'blocked' WHERE key = 'u/alice/4.jpg'").run();
    // A video counts once transcoded
    content.prepare("UPDATE media SET status = 'ready', hls_key = 'u/alice/3/hls/index.m3u8', duration_ms = 5000 WHERE key = 'u/alice/3.mp4'").run();
    // Claimed by a Story: deleted with it, so not offered
    await create(ctx("alice"), "alice", { authorId: "alice", media: { key: "u/alice/2.jpg", kind: "image", width: 1, height: 1 }, nsfw: false });

    const first = await library(ctx("alice"), "alice", undefined, 1);
    expect(first.items.map((i) => [i.key, i.thumb])).toEqual([["u/alice/3.mp4", "https://m.test/u/alice/3/hls/poster.jpg"]]);
    const second = await library(ctx("alice"), "alice", first.next!, 5);
    expect(second.items.map((i) => i.key)).toEqual(["u/alice/1.jpg"]);
    expect(second.next).toBeNull();

    const id = await create(ctx("alice"), "alice", { authorId: "alice", library: "u/alice/3.mp4", nsfw: false });
    expect((await reel(ctx("bob"), "alice")).items.find((s) => s.id === id)!.media).toMatchObject({ kind: "video", hls: "https://m.test/u/alice/3/hls/index.m3u8" });
    expect(content.prepare("SELECT ref FROM media WHERE key = 'u/alice/3.mp4'").get()).toEqual({ ref: null });
    await expect(create(ctx("bob"), "bob", { authorId: "bob", library: "u/alice/1.jpg", nsfw: false })).rejects.toMatchObject({ code: "not_found" });
    await expect(create(ctx("alice"), "alice", { authorId: "alice", library: "u/alice/4.jpg", nsfw: false })).rejects.toMatchObject({ code: "not_found" });

    // Purging the Story keeps a library object
    await remove(ctx("alice"), "alice", id);
    expect(content.prepare("SELECT COUNT(*) AS n FROM media WHERE key = 'u/alice/3.mp4'").get()).toEqual({ n: 1 });
  });
});

describe("Q&A sticker", () => {
  const ask = (n = 1) =>
    create(ctx("alice"), "alice", { authorId: "alice", media: upload("alice", n), nsfw: false, overlays: [{ type: "question", prompt: "Ask me anything", x: 0.5, y: 0.6, scale: 1, rotation: 0 }] });

  it("takes one final answer per viewer, notifies the author and lists answers to managers only", async () => {
    const id = await ask();
    await answer(ctx("bob"), "bob", id, "Favourite film?");
    await answer(ctx("bob", NOW + 1), "bob", id, "Changed my mind");
    await answer(ctx("carol", NOW + 2), "carol", id, "Where was this taken?");
    expect(env.jobs.filter((j) => j.type === "notify" && j.kind === "story_answer")).toEqual([
      { type: "notify", accountId: "alice", kind: "story_answer", actorId: "bob", subjectId: id },
      { type: "notify", accountId: "alice", kind: "story_answer", actorId: "carol", subjectId: id },
    ]);
    const first = await answers(ctx("alice"), "alice", id, undefined, 1);
    expect(first.items.map((a) => [a.account.id, a.text])).toEqual([["carol", "Where was this taken?"]]);
    const rest = await answers(ctx("alice"), "alice", id, first.next!, 5);
    expect(rest).toMatchObject({ items: [{ account: { id: "bob" }, text: "Favourite film?" }], next: null });
    await expect(answers(ctx("bob"), "bob", id, undefined, 5)).rejects.toMatchObject({ code: "forbidden" });

    expect((await reel(ctx("alice"), "alice")).items[0]).toMatchObject({ answers: 2, answered: false });
    expect((await reel(ctx("bob"), "alice")).items[0]).toMatchObject({ answers: null, answered: true });
    // Answering counts as a view
    expect(content.prepare("SELECT views FROM stories").get()).toEqual({ views: 2 });

    await remove(ctx("alice"), "alice", id);
    expect(count("SELECT COUNT(*) AS n FROM story_answers")).toBe(0);
  });

  it("queues the AI check for new answers; a blocked answer leaves the author's list and count once", async () => {
    const id = await ask();
    await answer(ctx("bob"), "bob", id, "nasty");
    await answer(ctx("bob", NOW + 1), "bob", id, "again");
    await answer(ctx("carol", NOW + 2), "carol", id, "kind");
    expect(env.jobs.filter((j) => j.type === "moderation.scan")).toEqual([
      { type: "moderation.scan", subject: "answer", id: `${id}:bob`, ai: false },
      { type: "moderation.scan", subject: "answer", id: `${id}:carol`, ai: false },
    ]);
    expect(await answerText(ctx(null), `${id}:bob`)).toEqual({ text: "nasty", responderId: "bob" });
    expect(await applyAnswerScan(ctx(null), `${id}:carol`, [])).toBe(false);
    expect(await applyAnswerScan(ctx(null), `${id}:bob`, ["hate"])).toBe(true);
    expect(await applyAnswerScan(ctx(null), `${id}:bob`, ["hate"])).toBe(false);
    expect(await answerText(ctx(null), `${id}:bob`)).toBeNull();
    expect((await answers(ctx("alice"), "alice", id, undefined, 5)).items.map((a) => a.account.id)).toEqual(["carol"]);
    expect((await reel(ctx("alice"), "alice")).items[0]).toMatchObject({ answers: 1 });
    // Still final for the answerer
    expect((await reel(ctx("bob"), "alice")).items[0]).toMatchObject({ answered: true });
  });

  it("shares an answer to a new Story with the question and the text, never the answerer", async () => {
    const id = await ask();
    await answer(ctx("bob"), "bob", id, "Pizza");
    const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };
    const shared = await create(ctx("alice", NOW + 1), "alice", { authorId: "alice", media: upload("alice", 2), nsfw: false, overlays: [{ type: "answer", storyId: id, responderId: "bob", ...at }] });
    const s = (await reel(ctx("carol"), "alice")).items.find((x) => x.id === shared)!;
    expect(s.overlays).toEqual([{ type: "answer", prompt: "Ask me anything", text: "Pizza", ...at }]);
    expect(JSON.stringify(s)).not.toContain("bob");

    // Only the author's own answers, and only while the AI check has not hidden them
    const share = (author: string, responderId: string, n: number) =>
      create(ctx(author, NOW + n), author, { authorId: author, media: upload(author, n), nsfw: false, overlays: [{ type: "answer", storyId: id, responderId, ...at }] });
    await expect(share("carol", "bob", 3)).rejects.toMatchObject({ code: "not_found" });
    await expect(share("alice", "carol", 4)).rejects.toMatchObject({ code: "not_found" });
    await applyAnswerScan(ctx(null), `${id}:bob`, ["hate"]);
    await expect(share("alice", "bob", 5)).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses answers to Stories without a question and to your own", async () => {
    const plain = await post(1);
    await expect(answer(ctx("bob"), "bob", plain, "hi")).rejects.toMatchObject({ code: "bad_request" });
    const id = await ask(2);
    await expect(answer(ctx("alice"), "alice", id, "hi")).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("reactions", () => {
  it("keeps the latest reaction per viewer, shows it to the owner and notifies only the first time", async () => {
    const id = await post(1);
    await react(ctx("bob"), "bob", id, "\u{1F525}");
    await react(ctx("bob"), "bob", id, "\u{1F602}");
    expect(env.jobs.filter((j) => j.type === "notify" && j.kind === "story_reaction")).toEqual([
      { type: "notify", accountId: "alice", kind: "story_reaction", actorId: "bob", subjectId: id },
    ]);
    expect((await reel(ctx("bob"), "alice")).items[0]!.reaction).toBe("\u{1F602}");
    expect((await viewers(ctx("alice"), "alice", id, undefined, 10)).items).toMatchObject([{ account: { id: "bob" }, reaction: "\u{1F602}" }]);
    expect(content.prepare("SELECT views FROM stories").get()).toEqual({ views: 1 });
    await expect(react(ctx("alice"), "alice", id, "\u{1F602}")).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("tips", () => {
  const points = (id: string) => env.commerce.prepare("SELECT balance, earnings FROM points_balance WHERE account_id = ?").get(id) as { balance: number; earnings: number } | undefined;
  beforeEach(() => {
    env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES ('bob', 100, 0)").run();
    env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, status, created_at, updated_at) VALUES ('chara', 'character', 'chara', 'Chara', 'alice', 'active', 0, 0)").run();
  });

  it("pays the author minus the fee once per idempotency key, only while they are in the creator program", async () => {
    const id = await post(1);
    await expect(tip(ctx("bob"), "bob", id, 50, null, "k1")).rejects.toMatchObject({ code: "creator_program_required" });
    expect((await reel(ctx("bob"), "alice")).tippable).toBe(false);

    env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at) VALUES ('alice', 'approved', 0)").run();
    expect((await reel(ctx("bob"), "alice")).tippable).toBe(true);
    expect((await reel(ctx("alice"), "alice")).tippable).toBe(false);
    const t1 = await tip(ctx("bob"), "bob", id, 50, null, "k1");
    expect(await tip(ctx("bob"), "bob", id, 50, null, "k1")).toBe(t1);
    expect(points("bob")).toEqual({ balance: 50, earnings: 0 });
    expect(points("alice")).toEqual({ balance: 0, earnings: 40 });
    expect(env.commerce.prepare("SELECT id, subject, subject_id FROM tips").all()).toEqual([{ id: t1, subject: "story", subject_id: id }]);
    expect(env.jobs.filter((j) => j.type === "notify" && j.kind === "tip")).toEqual([{ type: "notify", accountId: "alice", kind: "tip", actorId: "bob", subjectId: t1 }]);
    // The notification names the tip; only its recipient can ask what was tipped.
    expect(await commerce.receivedTip(ctx("alice"), "alice", t1)).toEqual({ fromId: "bob", subject: { type: "story", id } });
    await expect(commerce.receivedTip(ctx("bob"), "bob", t1)).rejects.toMatchObject({ code: "not_found" });
    await expect(tip(ctx("bob"), "bob", id, 80, null, "k2")).rejects.toMatchObject({ code: "payment_required" });
    await expect(tip(ctx("alice"), "alice", id, 10, null, "k3")).rejects.toMatchObject({ code: "bad_request" });
  });

  it("does not let a manager tip the Character they run", async () => {
    env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at) VALUES ('chara', 'approved', 0)").run();
    const id = await create(ctx("alice"), "alice", { authorId: "chara", media: upload("alice", 1), nsfw: false });
    env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES ('alice', 100, 0)").run();
    await expect(tip(ctx("alice"), "alice", id, 10, null, "k1")).rejects.toMatchObject({ code: "bad_request" });
    await tip(ctx("bob"), "bob", id, 10, null, "k2");
    expect(points("chara")).toEqual({ balance: 0, earnings: 8 });
  });
});

describe("post to Story", () => {
  it("puts a public post's scanned picture on the viewer's Story with a post card, never claiming the picture", async () => {
    content.prepare("INSERT INTO posts (id, author_id, text, media, status, created_at, updated_at) VALUES ('p1', 'bob', 'hello there', ?, 'published', 0, 0)").run(JSON.stringify([{ key: "u/bob/1.jpg", kind: "image", width: 800, height: 600 }]));
    content.prepare("INSERT INTO posts (id, author_id, text, media, status, created_at, updated_at) VALUES ('p2', 'bob', 'no picture', '[]', 'published', 0, 0)").run();
    upload("bob", 1);
    content.prepare("UPDATE media SET status = 'ready', ref = 'post:p1' WHERE key = 'u/bob/1.jpg'").run();

    const id = await create(ctx("alice"), "alice", { authorId: "alice", post: "p1", nsfw: false });
    const story = (await reel(ctx("carol"), "alice")).items.find((s) => s.id === id)!;
    expect(story.media).toMatchObject({ kind: "image", url: "https://m.test/u/bob/1.jpg" });
    expect(story.overlays).toEqual([expect.objectContaining({ type: "post", postId: "p1", username: "bob", displayName: "Bob", text: "hello there" })]);
    expect(content.prepare("SELECT ref FROM media WHERE key = 'u/bob/1.jpg'").get()).toEqual({ ref: "post:p1" });

    await expect(create(ctx("alice"), "alice", { authorId: "alice", post: "p2", nsfw: false })).rejects.toMatchObject({ code: "story_post_no_image" });
    // The post's picture outlives the Story
    await remove(ctx("alice"), "alice", id);
    expect(count("SELECT COUNT(*) AS n FROM media WHERE key = 'u/bob/1.jpg'")).toBe(1);
  });
});
