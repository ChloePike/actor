import { beforeEach, describe, expect, it } from "vitest";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import { block } from "../graph/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import * as topics from "../topics/index.ts";
import * as posts from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
let clock: number;

function ctx(viewer: string | null, now = ++clock): Ctx {
  return { ...testCtx(env, viewer ? { id: viewer, tier: 0 } : null, now), realtime: { bumpCounter: async () => {} } as unknown as Ctx["realtime"] };
}

let seq = 0;
/** A published post inserted directly; score orders For you, ids order everything else. author_private as stored. */
function post(authorId: string, opts: { score?: number; text?: string; authorPrivate?: number; replyTo?: string } = {}): string {
  const id = `p${String(++seq).padStart(4, "0")}`;
  const r = env.content
    .prepare("INSERT INTO posts (id, author_id, kind, text, reply_to, score, author_private, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)")
    .run(id, authorId, opts.replyTo ? "reply" : "post", opts.text ?? "hello", opts.replyTo ?? null, opts.score ?? 1, opts.authorPrivate ?? 0);
  env.content.prepare("INSERT INTO posts_fts (rowid, text) VALUES (?, ?)").run(r.lastInsertRowid, opts.text ?? "hello");
  return id;
}

const ids = (page: { items: Array<{ id: string }> }) => page.items.map((p) => p.id);
const row = (id: string) => env.content.prepare("SELECT status, review, ai_status, ai_labels, author_private FROM posts WHERE id = ?").get(id);

/** Every page of a list, checking that each one except the last is full */
async function all(fetch: (cursor: string | undefined) => Promise<{ items: Array<{ id: string }>; next: string | null }>, limit: number): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 50; i++) {
    const page = await fetch(cursor);
    out.push(...ids(page));
    if (!page.next) return out;
    expect(page.items).toHaveLength(limit);
    cursor = page.next;
  }
  throw new Error("did not end");
}

beforeEach(() => {
  env = testEnv({ "moderation.thresholds": { S1: 0.5 } });
  clock = NOW;
  seq = 0;
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, is_private, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', 0, 0)");
  for (const id of ["viewer", "pub", "blocked", "muted", "blocker"]) add.run(id, "human", id, id, null, 0);
  add.run("priv", "human", "priv", "priv", null, 1);
  add.run("owner", "human", "owner", "owner", null, 0);
  add.run("mira", "character", "mira", "Mira", "owner", 0);
});

describe("lists stay full despite filtering", () => {
  beforeEach(async () => {
    await block(ctx("viewer"), "viewer", "blocked", "block");
    await block(ctx("viewer"), "viewer", "muted", "mute");
    await block(ctx("blocker"), "blocker", "viewer", "block");
    // The viewer is an approved follower of the private author, so its posts stay visible where following matters.
    env.core.prepare("INSERT INTO follows (follower_id, followee_id, created_at) VALUES ('viewer', 'priv', 0)").run();
  });

  it("For you, topics and search drop excluded and private authors in SQL and page in full", async () => {
    const visible: string[] = [];
    // Runs of hidden posts between visible ones, longer than a page, by every kind of excluded author
    for (let i = 0; i < 12; i++) {
      for (const a of ["blocked", "muted", "blocker"]) post(a, { score: 1000 - seq, text: "#film hidden" });
      post("priv", { score: 1000 - seq, text: "#film private", authorPrivate: 1 });
      visible.push(post("pub", { score: 1000 - seq, text: "#film shown" }));
    }
    const c = ctx("viewer");
    expect(await all((cur) => posts.trending(c, cur, 5), 5)).toEqual(visible);
    for (let i = 1; i <= seq; i++) await topics.indexPost(c, `p${String(i).padStart(4, "0")}`, "#film");
    expect(await all((cur) => topics.latestPosts(c, "film", cur, 4), 4)).toEqual([...visible].reverse());
    const found = await posts.search(c, "film", 5);
    expect(found).toHaveLength(5);
    expect(found.every((p) => p.author.id === "pub")).toBe(true);
  });

  it("tops up pages when only the read-side filter catches a post (stale privacy flag)", async () => {
    // Private posts written before the backfill still say author_private = 0; hydrate hides them from non-followers.
    for (let i = 0; i < 6; i++) post("priv", { score: 1000 - seq, authorPrivate: 0 });
    const visible = Array.from({ length: 10 }, () => post("pub", { score: 1000 - seq }));
    const c = ctx("pub");
    const first = await posts.trending(c, undefined, 5);
    expect(ids(first)).toEqual(visible.slice(0, 5));
    expect(ids(await posts.trending(c, first.next!, 5))).toEqual(visible.slice(5));
  });

  it("replies, likes and the profile keep followed private authors and drop blocks and mutes", async () => {
    const root = post("pub");
    const shown = [post("priv", { replyTo: root }), post("pub", { replyTo: root })];
    for (let i = 0; i < 8; i++) post(i % 2 ? "blocked" : "muted", { replyTo: root });
    shown.push(post("pub", { replyTo: root }));
    const c = ctx("viewer");
    expect(await all((cur) => posts.replies(c, root, cur, 2), 2)).toEqual(shown);

    const liked = [post("pub"), post("priv"), post("blocked"), post("blocker"), post("muted"), post("pub")];
    liked.forEach((id, i) => env.content.prepare("INSERT INTO likes (account_id, post_id, created_at) VALUES ('pub', ?, ?)").run(id, i));
    expect(await all((cur) => posts.likedBy(c, "pub", cur, 1), 1)).toEqual([liked[5], liked[1], liked[0]]);

    // The profile lists top-level posts only; the private author's reply is not one.
    expect(ids(await posts.byAuthor(c, "priv", undefined, 20))).toEqual([liked[1]]);
  });
});

describe("author privacy on posts", () => {
  it("is set at insert and follows a privacy toggle through the posts.privacy job", async () => {
    const before = await posts.create(ctx("priv"), "priv", { authorId: "priv", text: "a", media: [], nsfw: false });
    expect(row(before)).toMatchObject({ author_private: 1 });
    const own = [post("pub"), post("pub"), post("pub")];

    await accounts.updateProfile(ctx("pub"), "pub", "pub", { isPrivate: true });
    expect(env.jobs).toContainEqual({ type: "posts.privacy", authorId: "pub" });
    // Bounded chunks: the job re-enqueues itself while rows remain, then converges.
    expect(await posts.syncAuthorPrivacy(ctx(null), "pub", 2)).toBe(true);
    expect(await posts.syncAuthorPrivacy(ctx(null), "pub", 2)).toBe(false);
    expect(own.map((id) => row(id))).toEqual(own.map(() => expect.objectContaining({ author_private: 1 })));
    expect(ids(await posts.trending(ctx("viewer"), undefined, 10))).toEqual([]);

    await accounts.updateProfile(ctx("pub"), "pub", "pub", { isPrivate: false });
    expect(await posts.syncAuthorPrivacy(ctx(null), "pub")).toBe(false);
    expect(await posts.syncAuthorPrivacy(ctx(null), "pub")).toBe(false);
    expect(ids(await posts.trending(ctx("viewer"), undefined, 10)).sort()).toEqual(own);
  });

  it("backfill pages over private accounts", async () => {
    expect(await accounts.privateIdsPage(ctx(null), null, 10)).toEqual(["priv"]);
    expect(await accounts.privateIdsPage(ctx(null), "priv", 10)).toEqual([]);
  });
});

describe("AI gate for generated posts", () => {
  const accountPosts = (id: string) => (env.core.prepare("SELECT posts FROM accounts WHERE id = ?").get(id) as { posts: number }).posts;

  it("keeps a pending post out of every read, counter and fan-out until it passes", async () => {
    const id = await posts.createGenerated(ctx(null), "mira", { text: "#film hello", nsfw: false, review: false });
    expect(row(id)).toMatchObject({ status: "draft", review: 0, ai_status: "pending" });
    expect(env.jobs).toEqual([{ type: "moderation.scan", subject: "post", id }]);
    for (const viewer of [null, "viewer", "owner"]) {
      const c = ctx(viewer);
      expect(await posts.hydrate(c, [id], { direct: true })).toEqual([]);
      expect(ids(await posts.trending(c, undefined, 10))).toEqual([]);
      expect(ids(await posts.byAuthor(c, "mira", undefined, 10))).toEqual([]);
    }
    await expect(posts.like(ctx("viewer"), "viewer", id, true)).rejects.toMatchObject({ code: "not_found" });
    // The minute cron only publishes 'scheduled' posts.
    expect(await posts.publishDue(ctx(null, NOW + 3600_000))).toBe(0);
    expect(accountPosts("mira")).toBe(0);

    expect(await posts.applyScan(ctx(null), id, [])).toBe("published");
    expect(accountPosts("mira")).toBe(1);
    expect(env.jobs).toContainEqual({ type: "fanout.post", postId: id, authorId: "mira" });
    expect(env.jobs).toContainEqual({ type: "search.index", postId: id });
    expect(ids(await posts.trending(ctx("viewer"), undefined, 10))).toEqual([id]);
  });

  it("flags a blocked post as a draft in the owner's queue and re-checks it on release", async () => {
    const id = await posts.createGenerated(ctx(null), "mira", { text: "bad", nsfw: false, review: false });
    expect(await posts.applyScan(ctx(null), id, ["S1"])).toBe("flagged");
    expect(await posts.applyScan(ctx(null), id, ["S1"])).toBeNull();
    expect(row(id)).toMatchObject({ status: "draft", ai_status: "flagged", ai_labels: '["S1"]' });
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "owner", kind: "post_flagged", actorId: "mira", subjectId: id });
    expect(env.content.prepare("SELECT subject, subject_id, owner_id FROM moderation_blocks").all()).toEqual([{ subject: "post", subject_id: id, owner_id: "owner" }]);
    expect(accountPosts("mira")).toBe(0);
    expect(ids(await posts.trending(ctx(null), undefined, 10))).toEqual([]);

    const queue = await posts.queue(ctx("owner"), ["mira"], "drafts", undefined, 10);
    expect(queue.items).toMatchObject([{ id, status: "draft", review: false, ai: { status: "flagged", labels: ["S1"] } }]);
    expect(await posts.backlogCounts(ctx("owner"), ["mira"])).toEqual(new Map([["mira", 1]]));

    await posts.updateQueued(ctx("owner"), "owner", id, { text: "better" });
    expect(await posts.release(ctx("owner"), "owner", id, false)).toBe("checking");
    expect(row(id)).toMatchObject({ status: "draft", ai_status: "pending", ai_labels: null });
    expect(await posts.applyScan(ctx(null), id, [])).toBe("published");
    expect(row(id)).toMatchObject({ status: "published", ai_status: null });
  });

  it("takes down a published post that is blocked after the fact and files a report", async () => {
    const id = await posts.create(ctx("pub"), "pub", { authorId: "pub", text: "x", media: [], nsfw: false });
    expect(await posts.applyScan(ctx(null), id, [])).toBeNull();
    expect(await posts.applyScan(ctx(null), id, ["S1"])).toBe("removed");
    expect(row(id)).toMatchObject({ status: "removed" });
    expect(env.content.prepare("SELECT reporter_id, subject_id, reason FROM reports").all()).toEqual([{ reporter_id: "system", subject_id: id, reason: "ai: S1" }]);
  });
});
