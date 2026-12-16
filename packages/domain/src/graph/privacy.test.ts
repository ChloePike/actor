import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ConfigCache, DbSessions, Job, JobBus, Logger, MediaStore, PaymentProvider } from "@app/core";
import { MIGRATION_DIRS } from "@app/db";
import { beforeEach, describe, expect, it } from "vitest";
import * as accounts from "../accounts/index.ts";
import type { Ctx, RealtimePort } from "../context.ts";
import * as posts from "../posts/index.ts";
import * as stories from "../stories/index.ts";
import * as topics from "../topics/index.ts";
import { answerFollowRequest, block, blocked, follow, followRequests, list, relationship, unblock, unfollow } from "./index.ts";

const migrations = new URL("../../../db/", import.meta.url).pathname;

/** Minimal D1 surface over node:sqlite; batch() runs in one transaction on one connection, like D1. */
function d1(db: DatabaseSync) {
  const prepare = (sql: string) => {
    let params: SQLInputValue[] = [];
    const s = {
      bind: (...p: unknown[]) => ((params = p as SQLInputValue[]), s),
      first: async () => (db.prepare(sql).get(...params) as unknown) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...params) }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
    };
    return s;
  };
  return {
    prepare,
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
      db.exec("BEGIN");
      const out = [];
      for (const st of stmts) out.push(await st.run());
      db.exec("COMMIT");
      return out;
    },
  };
}

function open(name: keyof typeof MIGRATION_DIRS) {
  const db = new DatabaseSync(":memory:");
  const dir = migrations + MIGRATION_DIRS[name];
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(`${dir}/${f}`, "utf8"));
  return db;
}

const NOW = 1_800_000_000_000;
let core: DatabaseSync;
let content: DatabaseSync;
let jobs: Job[];
let clock: number;

function ctx(viewer: string | null): Ctx {
  const dbs = { core: d1(core), content: d1(content) };
  return {
    db: { get: (n: "core" | "content") => dbs[n], primary: (n: "core" | "content") => dbs[n] } as unknown as DbSessions,
    config: { get: async (_k: string, fb: unknown) => fb } as unknown as ConfigCache,
    media: { publicUrl: (k: string) => `https://m.test/${k}` } as MediaStore,
    jobs: { dispatch: async (j: Job) => void jobs.push(j), dispatchMany: async (js: Job[]) => void jobs.push(...js) } as unknown as JobBus,
    realtime: { bumpCounter: async () => {} } as unknown as RealtimePort,
    payments: {} as PaymentProvider,
    stablecoins: { mode: "manual", send: async () => null },
    log: {} as Logger,
    now: ++clock,
    viewer: viewer ? { id: viewer, tier: 0 } : null,
  };
}

/** Inserts a published post directly (posts.create also dispatches fan-out jobs this test does not need). */
function post(id: string, authorId: string, text = "hello", replyTo: string | null = null) {
  content
    .prepare("INSERT INTO posts (id, author_id, kind, text, reply_to, score, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 0, 0)")
    .run(id, authorId, replyTo ? "reply" : "post", text, replyTo);
}

const ids = (page: { items: Array<{ id: string }> }) => page.items.map((p) => p.id);
const followRow = (a: string, b: string) => core.prepare("SELECT 1 AS x FROM follows WHERE follower_id = ? AND followee_id = ?").get(a, b) ?? null;
const counts = (id: string) => core.prepare("SELECT followers, following FROM accounts WHERE id = ?").get(id);

beforeEach(() => {
  core = open("core");
  content = open("content");
  jobs = [];
  clock = NOW;
  const add = core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, is_private, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', 0, 0)");
  add.run("alice", "human", "alice", "Alice", null, 1);
  add.run("bob", "human", "bob", "Bob", null, 0);
  add.run("carol", "human", "carol", "Carol", null, 0);
  add.run("dave", "human", "dave", "Dave", null, 0);
  // A private Character owned by dave
  add.run("mira", "character", "mira", "Mira", "dave", 1);
  post("p_alice", "alice", "#film from alice");
  post("p_bob", "bob", "#film from bob");
  post("p_mira", "mira", "mira");
  post("r_bob_on_alice", "bob", "reply", "p_alice");
});

describe("private accounts", () => {
  it("keeps a private account's posts out of every list for non-followers", async () => {
    for (const viewer of [null, "carol"]) {
      const c = ctx(viewer);
      expect(ids(await posts.trending(c, undefined, 20)).sort()).toEqual(["p_bob"]);
      expect((await posts.hydrate(c, ["p_alice", "p_bob"], { direct: true })).map((p) => p.id)).toEqual(["p_bob"]);
      await expect(posts.byAuthor(c, "alice", undefined, 20)).rejects.toMatchObject({ code: "private_account" });
      await expect(posts.likedBy(c, "alice", undefined, 20)).rejects.toMatchObject({ code: "private_account" });
      await expect(list(c, "alice", "followers", undefined, 20)).rejects.toMatchObject({ code: "private_account" });
      await expect(posts.replies(c, "p_alice", undefined, 20)).rejects.toMatchObject({ code: "not_found" });
    }
    await topics.indexPost(ctx(null), "p_alice", "#film from alice");
    await topics.indexPost(ctx(null), "p_bob", "#film from bob");
    expect(ids(await topics.latestPosts(ctx("carol"), "film", undefined, 20))).toEqual(["p_bob"]);
  });

  it("hides likes of private posts on a public profile", async () => {
    content.prepare("INSERT INTO likes (account_id, post_id, created_at) VALUES ('bob', 'p_alice', 1), ('bob', 'p_bob', 2)").run();
    expect(ids(await posts.likedBy(ctx("carol"), "bob", undefined, 20))).toEqual(["p_bob"]);
  });

  it("refuses likes, bookmarks, replies and quotes on posts the actor cannot see", async () => {
    const c = ctx("carol");
    await expect(posts.like(c, "carol", "p_alice", true)).rejects.toMatchObject({ code: "not_found" });
    await expect(posts.bookmark(c, "carol", "p_alice", true)).rejects.toMatchObject({ code: "not_found" });
    await expect(posts.create(c, "carol", { authorId: "carol", text: "hi", media: [], nsfw: false, replyTo: "p_alice" })).rejects.toMatchObject({ code: "not_found" });
    await expect(posts.create(c, "carol", { authorId: "carol", text: "hi", media: [], nsfw: false, quoteOf: "p_alice" })).rejects.toMatchObject({ code: "not_found" });
    expect(content.prepare("SELECT COUNT(*) AS n FROM likes").get()).toEqual({ n: 0 });
  });

  it("shows everything to the account itself and to whoever manages it", async () => {
    expect(ids(await posts.byAuthor(ctx("alice"), "alice", undefined, 20))).toEqual(["p_alice"]);
    expect(ids(await posts.byAuthor(ctx("dave"), "mira", undefined, 20))).toEqual(["p_mira"]);
    expect((await relationship(ctx("dave"), "mira")).canView).toBe(true);
    // The owner follows its own private Character directly, without a request.
    expect(await follow(ctx("dave"), "dave", "mira")).toBe("following");
  });

  it("turns a follow into a request that the owner approves", async () => {
    expect(await follow(ctx("carol"), "carol", "alice")).toBe("requested");
    expect(await follow(ctx("carol"), "carol", "alice")).toBe("requested");
    expect(jobs).toEqual([{ type: "notify", accountId: "alice", kind: "follow_request", actorId: "carol", subjectId: "alice" }]);
    expect(await relationship(ctx("carol"), "alice")).toMatchObject({ following: false, requested: true, canView: false });

    await expect(followRequests(ctx("bob"), "bob", "alice", undefined, 20)).rejects.toMatchObject({ code: "forbidden" });
    const reqs = await followRequests(ctx("alice"), "alice", "alice", undefined, 20);
    expect(reqs.items.map((r) => r.account.username)).toEqual(["carol"]);

    await answerFollowRequest(ctx("alice"), "alice", "alice", "carol", true);
    expect(jobs).toContainEqual({ type: "notify", accountId: "carol", kind: "follow_accepted", actorId: "alice", subjectId: "alice" });
    expect(counts("alice")).toEqual({ followers: 1, following: 0 });
    expect(counts("carol")).toEqual({ followers: 0, following: 1 });
    expect(ids(await posts.byAuthor(ctx("carol"), "alice", undefined, 20))).toEqual(["p_alice"]);
    expect(ids(await posts.replies(ctx("carol"), "p_alice", undefined, 20))).toEqual(["r_bob_on_alice"]);
    await expect(answerFollowRequest(ctx("alice"), "alice", "alice", "carol", true)).rejects.toMatchObject({ code: "not_found" });
  });

  it("lets the owner decline and the requester withdraw", async () => {
    await follow(ctx("carol"), "carol", "alice");
    await follow(ctx("bob"), "bob", "alice");
    await answerFollowRequest(ctx("alice"), "alice", "alice", "carol", false);
    await unfollow(ctx("bob"), "bob", "alice");
    expect((await followRequests(ctx("alice"), "alice", "alice", undefined, 20)).items).toEqual([]);
    expect(followRow("carol", "alice")).toBeNull();
    expect(counts("alice")).toEqual({ followers: 0, following: 0 });
  });

  it("pages follow requests by (created_at, requester)", async () => {
    for (const who of ["bob", "carol", "dave"]) await follow(ctx(who), who, "alice");
    const first = await followRequests(ctx("alice"), "alice", "alice", undefined, 2);
    const second = await followRequests(ctx("alice"), "alice", "alice", first.next ?? undefined, 2);
    expect([...first.items, ...second.items].map((r) => r.account.id)).toEqual(["dave", "carol", "bob"]);
    expect(second.next).toBeNull();
  });

  it("accepts pending requests when the account goes public", async () => {
    await follow(ctx("carol"), "carol", "alice");
    await follow(ctx("bob"), "bob", "alice");
    await accounts.updateProfile(ctx("alice"), "alice", "alice", { isPrivate: false });
    expect(followRow("carol", "alice")).not.toBeNull();
    expect(counts("alice")).toEqual({ followers: 2, following: 0 });
    expect(counts("bob")).toEqual({ followers: 0, following: 1 });
    expect(core.prepare("SELECT COUNT(*) AS n FROM follow_requests").get()).toEqual({ n: 0 });
  });

  it("gates Stories the same way", async () => {
    content.prepare("INSERT INTO stories (id, author_id, media, expires_at, created_at) VALUES ('s1', 'alice', '{\"key\":\"k\",\"kind\":\"image\",\"width\":1,\"height\":1}', ?, 0)").run(NOW + 3600_000);
    await expect(stories.reel(ctx("carol"), "alice")).rejects.toMatchObject({ code: "not_found" });
    expect((await stories.reel(ctx("alice"), "alice")).items).toHaveLength(1);
  });
});

describe("follow lists", () => {
  it("lists mutual follows of an account and followers the viewer knows", async () => {
    await follow(ctx("bob"), "bob", "carol");
    await follow(ctx("carol"), "carol", "bob");
    await follow(ctx("bob"), "bob", "dave");
    await follow(ctx("dave"), "dave", "carol");
    expect((await list(ctx("bob"), "bob", "mutual", undefined, 20)).items).toEqual(["carol"]);
    expect((await list(ctx("dave"), "carol", "known", undefined, 20)).items).toEqual([]);
    expect((await list(ctx("carol"), "dave", "known", undefined, 20)).items).toEqual(["bob"]);
  });
});

describe("blocks and mutes", () => {
  it("makes the blocker invisible to the blocked account and cuts follows both ways", async () => {
    await follow(ctx("carol"), "carol", "bob");
    await follow(ctx("bob"), "bob", "carol");
    await block(ctx("bob"), "bob", "carol", "block");
    expect(followRow("carol", "bob")).toBeNull();
    expect(followRow("bob", "carol")).toBeNull();
    expect(counts("bob")).toEqual({ followers: 0, following: 0 });

    const c = ctx("carol");
    expect(ids(await posts.trending(c, undefined, 20))).toEqual([]);
    await expect(posts.byAuthor(c, "bob", undefined, 20)).rejects.toMatchObject({ code: "not_found" });
    await expect(follow(c, "carol", "bob")).rejects.toMatchObject({ code: "forbidden" });
    expect((await accounts.search(c, "@bob", undefined, 10)).map((a) => a.id)).toEqual([]);
    expect((await accounts.search(ctx("dave"), "@bob", undefined, 10)).map((a) => a.id)).toEqual(["bob"]);

    // The blocker keeps the blocked account's profile reachable (to unblock) but out of feeds.
    expect(ids(await posts.trending(ctx("bob"), undefined, 20))).toEqual(["p_bob"]);
    expect(await relationship(ctx("bob"), "carol")).toMatchObject({ blocking: true, canView: true });

    await unblock(ctx("bob"), "bob", "carol", "block");
    expect(ids(await posts.trending(c, undefined, 20))).toEqual(["p_bob"]);
  });

  it("drops muted accounts from feeds but not from their own profile", async () => {
    await block(ctx("carol"), "carol", "bob", "mute");
    const c = ctx("carol");
    expect(ids(await posts.trending(c, undefined, 20))).toEqual([]);
    expect(ids(await posts.byAuthor(c, "bob", undefined, 20))).toEqual(["p_bob"]);
    expect(await relationship(c, "bob")).toMatchObject({ muting: true, blocking: false });
    // Muting a blocked account keeps the block; unmute does not remove a block.
    await block(c, "carol", "bob", "block");
    await block(c, "carol", "bob", "mute");
    await unblock(c, "carol", "bob", "mute");
    expect(await relationship(c, "bob")).toMatchObject({ blocking: true });
  });

  it("lists blocked and muted accounts separately, newest first", async () => {
    await block(ctx("carol"), "carol", "bob", "block");
    await block(ctx("carol"), "carol", "dave", "block");
    await block(ctx("carol"), "carol", "alice", "mute");
    const first = await blocked(ctx("carol"), "carol", "block", undefined, 1);
    const second = await blocked(ctx("carol"), "carol", "block", first.next ?? undefined, 1);
    expect([...first.items, ...second.items].map((b) => b.account.id)).toEqual(["dave", "bob"]);
    expect(second.next).toBeNull();
    expect((await blocked(ctx("carol"), "carol", "mute", undefined, 10)).items.map((b) => [b.account.id, b.kind])).toEqual([["alice", "mute"]]);
  });
});
