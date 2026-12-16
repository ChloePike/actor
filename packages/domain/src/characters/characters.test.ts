import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Job } from "@app/core";
import type { ConfigCache, DbSessions, JobBus, Logger, MediaStore, PaymentProvider } from "@app/core";
import { MIGRATION_DIRS } from "@app/db";
import { beforeEach, describe, expect, it } from "vitest";
import * as accounts from "../accounts/index.ts";
import type { Ctx, RealtimePort } from "../context.ts";
import * as posts from "../posts/index.ts";
import { accept, assertCanChatAs, dueAutoposts, invite, invites, MAX_PENDING, members, publishGenerated, settings, studio, update } from "./index.ts";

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
const HOUR = 3600_000;
const TIERS = {
  "0": { autoPostsPerDay: 1, autoStory: false, proactiveComments: false },
  "1": { autoPostsPerDay: 3, autoStory: false, proactiveComments: false },
  "2": { autoPostsPerDay: 10, autoStory: true, proactiveComments: true },
};
let core: DatabaseSync;
let content: DatabaseSync;
let jobs: Job[];

function ctx(viewerId: string | null, now = NOW): Ctx {
  const dbs = { core: d1(core), content: d1(content) };
  const config: Record<string, unknown> = { tiers: TIERS, "moderation.sample_rate": 1 };
  return {
    db: { get: (n: "core" | "content") => dbs[n], primary: (n: "core" | "content") => dbs[n] } as unknown as DbSessions,
    config: { get: async (k: string, fb: unknown) => config[k] ?? fb } as unknown as ConfigCache,
    media: { publicUrl: (k: string) => `https://m.test/${k}` } as MediaStore,
    jobs: { dispatch: async (j: Job) => void jobs.push(j), dispatchMany: async (js: Job[]) => void jobs.push(...js) } as unknown as JobBus,
    realtime: { bumpCounter: async () => {} } as unknown as RealtimePort,
    payments: {} as PaymentProvider,
    stablecoins: { mode: "manual", send: async () => null },
    log: {} as Logger,
    now,
    viewer: viewerId ? { id: viewerId, tier: 0 } : null,
  };
}

const statusOf = (id: string) => content.prepare("SELECT status, review FROM posts WHERE id = ?").get(id) as { status: string; review: number };

beforeEach(() => {
  core = open("core");
  content = open("content");
  jobs = [];
  const add = core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)");
  add.run("alice", "human", "alice", "Alice", null, 1);
  add.run("bob", "human", "bob", "Bob", null, 0);
  add.run("carol", "human", "carol", "Carol", null, 0);
  add.run("mira", "character", "mira", "Mira", "alice", 0);
  core.prepare("INSERT INTO characters (account_id, persona, review_status, created_at, updated_at) VALUES ('mira', 'A photographer', 'approved', 0, 0)").run();
});

describe("character settings", () => {
  it("bounds the schedule and comment level by the owner's tier, not the editor's", async () => {
    const c = ctx("alice");
    await update(c, "alice", "mira", { autopost: { postsPerDay: 3, story: false }, comments: "passive" });
    await expect(update(c, "alice", "mira", { autopost: { postsPerDay: 4, story: false } })).rejects.toMatchObject({ code: "tier_required", details: { limit: 3 } });
    await expect(update(c, "alice", "mira", { autopost: { postsPerDay: 3, story: true } })).rejects.toMatchObject({ code: "tier_required" });
    await expect(update(c, "alice", "mira", { comments: "proactive" })).rejects.toMatchObject({ code: "tier_required" });

    // A manager on the free tier configures within Alice's tier.
    core.prepare("INSERT INTO agency_members (agency_id, member_id, role, created_at, accepted_at) VALUES ('alice', 'bob', 'manager', 0, 0)").run();
    core.prepare("UPDATE accounts SET tier = 2 WHERE id = 'alice'").run();
    await update(ctx("bob"), "bob", "mira", { autopost: { postsPerDay: 10, story: true }, comments: "proactive" });
    const s = await settings(ctx("bob"), "bob", "mira");
    expect(s).toMatchObject({ autopost: { postsPerDay: 10, story: true }, comments: "proactive", limits: { autoPostsPerDay: 10, autoStory: true, proactiveComments: true }, canConfigure: true });
  });

  it("keeps values above a lowered tier but never raises them past it", async () => {
    core.prepare("UPDATE characters SET autopost = '{\"postsPerDay\":10,\"story\":true}', proactive = 2 WHERE account_id = 'mira'").run();
    const c = ctx("alice");
    // Unchanged values pass; other fields still save.
    await update(c, "alice", "mira", { autopost: { postsPerDay: 10, story: true }, comments: "proactive", greeting: "hi" });
    await update(c, "alice", "mira", { autopost: { postsPerDay: 5, story: false } });
    await expect(update(c, "alice", "mira", { autopost: { postsPerDay: 6, story: false } })).rejects.toMatchObject({ code: "tier_required" });
    expect((await settings(c, "alice", "mira")).autopost).toEqual({ postsPerDay: 5, story: false });
  });

  it("saves profile, persona details and publish settings; persona edits go back to review", async () => {
    const c = ctx("alice");
    await update(c, "alice", "mira", {
      displayName: "Mira Vale",
      avatarKey: "u/alice/1.jpg",
      persona: "Repairs old cameras",
      style: ["brief", "snarky", "brief"],
      topics: ["film"],
      appearance: "Short black hair",
      publishMode: "agency",
      review: true,
    });
    const s = await settings(c, "alice", "mira");
    expect(s).toMatchObject({
      account: { displayName: "Mira Vale", avatar: "https://m.test/u/alice/1.jpg", creator: { id: "alice", username: "alice" } },
      persona: "Repairs old cameras",
      style: ["brief", "snarky"],
      topics: ["film"],
      appearance: "Short black hair",
      publishMode: "agency",
      review: true,
      reviewStatus: "pending",
    });
    expect(jobs).toContainEqual({ type: "moderation.scan", subject: "character", id: "mira" });
    await expect(update(c, "alice", "mira", { avatarKey: "u/bob/1.jpg" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(update(ctx("bob"), "bob", "mira", { greeting: "hi" })).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("agency members", () => {
  it("grants access only after the invitation is accepted; editors work the queue but cannot configure", async () => {
    await invite(ctx("alice"), "alice", "bob", "editor");
    expect(jobs).toContainEqual({ type: "notify", accountId: "bob", kind: "agency_invite", actorId: "alice", subjectId: "alice" });
    expect(await accounts.canManage(ctx("bob"), "bob", "mira")).toBe(false);
    expect((await invites(ctx("bob"), "bob")).map((i) => [i.agency.id, i.role])).toEqual([["alice", "editor"]]);

    await accept(ctx("bob"), "bob", "alice");
    expect(await accounts.canManage(ctx("bob"), "bob", "mira")).toBe(true);
    expect(await accounts.canConfigure(ctx("bob"), "bob", "mira")).toBe(false);
    expect((await settings(ctx("bob"), "bob", "mira")).canConfigure).toBe(false);
    expect((await studio(ctx("bob"), "bob")).map((s) => [s.account.id, s.role])).toEqual([["mira", "editor"]]);

    // Re-inviting changes the role and keeps the acceptance.
    await invite(ctx("alice"), "alice", "bob", "manager");
    expect(await members(ctx("alice"), "alice")).toMatchObject([{ account: { id: "bob" }, role: "manager", accepted: true }]);
    expect(await accounts.canConfigure(ctx("bob"), "bob", "mira")).toBe(true);
    // Membership covers the agency's Characters, not the agency account itself.
    expect(await accounts.canManage(ctx("bob"), "bob", "alice")).toBe(false);
  });

  it("lets owners and managers write as the Character in chat, never editors or strangers", async () => {
    await assertCanChatAs(ctx("alice"), "alice", "mira");
    await expect(assertCanChatAs(ctx("bob"), "bob", "mira")).rejects.toMatchObject({ code: "forbidden" });
    core.prepare("INSERT INTO agency_members (agency_id, member_id, role, created_at, accepted_at) VALUES ('alice', 'bob', 'editor', 0, 0)").run();
    await expect(assertCanChatAs(ctx("bob"), "bob", "mira")).rejects.toMatchObject({ code: "forbidden" });
    core.prepare("UPDATE agency_members SET role = 'manager' WHERE member_id = 'bob'").run();
    await assertCanChatAs(ctx("bob"), "bob", "mira");
    // Not a Character, or one that is no longer active.
    await expect(assertCanChatAs(ctx("alice"), "alice", "alice")).rejects.toMatchObject({ code: "forbidden" });
    core.prepare("UPDATE accounts SET status = 'suspended' WHERE id = 'mira'").run();
    await expect(assertCanChatAs(ctx("alice"), "alice", "mira")).rejects.toMatchObject({ code: "not_found" });
  });

  it("rejects inviting yourself, Characters and unknown accounts", async () => {
    await expect(invite(ctx("alice"), "alice", "alice", "editor")).rejects.toMatchObject({ code: "bad_request" });
    await expect(invite(ctx("alice"), "alice", "mira", "editor")).rejects.toMatchObject({ code: "not_found" });
    await expect(invite(ctx("alice"), "alice", "nobody", "editor")).rejects.toMatchObject({ code: "not_found" });
    await expect(invite(ctx("mira"), "mira", "bob", "editor")).rejects.toMatchObject({ code: "forbidden" });
    await expect(accept(ctx("carol"), "carol", "alice")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("generated content and the queue", () => {
  it("sends to the AI check, holds for review, or skips when the operator publishes by hand", async () => {
    const direct = await publishGenerated(ctx(null), "mira", "Out shooting today");
    expect(statusOf(direct!)).toEqual({ status: "draft", review: 0 });
    expect(jobs).toEqual([{ type: "moderation.scan", subject: "post", id: direct }]);
    expect(await posts.applyScan(ctx(null, NOW + 1), direct!, [])).toBe("published");
    expect(statusOf(direct!)).toEqual({ status: "published", review: 0 });
    expect(jobs).toContainEqual({ type: "fanout.post", postId: direct, authorId: "mira" });

    core.prepare("UPDATE characters SET review = 1 WHERE account_id = 'mira'").run();
    const held = await publishGenerated(ctx(null, NOW + 1), "mira", "A cat moved into the shop");
    expect(statusOf(held!)).toEqual({ status: "draft", review: 1 });
    expect((await settings(ctx("alice"), "alice", "mira")).pending).toBe(1);
    const pending = await posts.queue(ctx("alice"), ["mira"], "pending", undefined, 20);
    expect(pending.items.map((i) => [i.id, i.review, i.publishAt])).toEqual([[held, true, new Date(NOW + 1).toISOString()]]);
    expect((await posts.queue(ctx("alice"), ["mira"], "drafts", undefined, 20)).items).toEqual([]);

    core.prepare("UPDATE accounts SET publish_mode = 'agency' WHERE id = 'mira'").run();
    expect(await publishGenerated(ctx(null), "mira", "nope")).toBeNull();
  });

  it("a generated comment passes the same AI check before it shows under the post", async () => {
    const parent = (await publishGenerated(ctx(null), "mira", "Out shooting today"))!;
    await posts.applyScan(ctx(null, NOW + 1), parent, []);
    jobs.length = 0;
    const reply = (await publishGenerated(ctx(null, NOW + 2), "mira", "the light was perfect", { replyTo: parent }))!;
    expect(content.prepare("SELECT kind, status, reply_to, root_id FROM posts WHERE id = ?").get(reply)).toEqual({ kind: "reply", status: "draft", reply_to: parent, root_id: parent });
    expect(jobs).toEqual([{ type: "moderation.scan", subject: "post", id: reply }]);
    expect(await posts.applyScan(ctx(null, NOW + 3), reply, ["hate"])).toBe("flagged");
    expect(statusOf(reply)).toEqual({ status: "draft", review: 0 });
  });

  it("approval hands a draft to the AI check, which schedules a future plan and publishes a past one, exactly once", async () => {
    core.prepare("UPDATE characters SET review = 1 WHERE account_id = 'mira'").run();
    const a = (await publishGenerated(ctx(null, NOW), "mira", "first"))!;
    const b = (await publishGenerated(ctx(null, NOW + 1), "mira", "second"))!;
    expect(jobs).toEqual([]);
    const c = ctx("alice", NOW + 10);
    await posts.updateQueued(c, "alice", a, { publishAt: NOW + 2 * HOUR, text: "first, edited" });
    await expect(posts.release(ctx("bob"), "bob", a, true)).rejects.toMatchObject({ code: "forbidden" });
    expect(await posts.release(c, "alice", a, false)).toBe("checking");
    expect(await posts.release(c, "alice", b, false)).toBe("checking");
    // While the check runs the draft is locked: the verdict applies to the text that was sent.
    await expect(posts.release(c, "alice", b, false)).rejects.toMatchObject({ code: "conflict" });
    await expect(posts.updateQueued(c, "alice", b, { text: "changed" })).rejects.toMatchObject({ code: "conflict" });
    expect((await posts.queue(c, ["mira"], "drafts", undefined, 20)).items.map((i) => [i.id, i.ai])).toEqual([
      [b, { status: "pending", labels: [] }],
      [a, { status: "pending", labels: [] }],
    ]);

    expect(await posts.applyScan(ctx(null, NOW + 20), a, [])).toBe("scheduled");
    expect(await posts.applyScan(ctx(null, NOW + 20), b, [])).toBe("published");
    expect(await posts.applyScan(ctx(null, NOW + 21), b, [])).toBeNull();
    expect((await posts.queue(c, ["mira"], "scheduled", undefined, 20)).items).toMatchObject([{ id: a, text: "first, edited", status: "scheduled", review: false, ai: null }]);
    expect((await posts.queue(c, ["mira"], "published", undefined, 20)).items.map((i) => i.id)).toEqual([b]);
    // The text passed already, so publishing does not queue a second scan.
    expect(jobs.filter((j) => j.type === "moderation.scan")).toHaveLength(2);

    // The cron publishes the scheduled one once it is due.
    expect(await posts.publishDue(ctx(null, NOW + 3 * HOUR))).toBe(1);
    expect(statusOf(a).status).toBe("published");
  });

  it("unscheduling moves a post back to drafts; past plans are rejected", async () => {
    const id = await posts.create(ctx("alice"), "alice", { authorId: "mira", text: "later", media: [], nsfw: false, scheduledAt: NOW + HOUR });
    await expect(posts.updateQueued(ctx("alice"), "alice", id, { publishAt: NOW - 1 })).rejects.toMatchObject({ code: "bad_request" });
    await posts.updateQueued(ctx("alice"), "alice", id, { publishAt: null });
    expect(statusOf(id)).toEqual({ status: "draft", review: 0 });
    expect((await posts.queue(ctx("alice"), ["mira"], "drafts", undefined, 20)).items.map((i) => i.id)).toEqual([id]);
  });

  it("approve all releases every pending draft of the given Characters", async () => {
    core.prepare("UPDATE characters SET review = 1 WHERE account_id = 'mira'").run();
    for (let i = 0; i < 3; i++) await publishGenerated(ctx(null, NOW + i), "mira", `post ${i}`);
    expect(await posts.approveAll(ctx("alice", NOW + 10), ["mira"])).toBe(3);
    expect((await posts.queue(ctx("alice"), ["mira"], "pending", undefined, 20)).items).toEqual([]);
  });

  it("the cron publishes due scheduled posts and leaves removed and future ones alone", async () => {
    const c = ctx("alice");
    const due = await posts.create(c, "alice", { authorId: "mira", text: "due", media: [], nsfw: false, scheduledAt: NOW + HOUR });
    const gone = await posts.create(c, "alice", { authorId: "mira", text: "gone", media: [], nsfw: false, scheduledAt: NOW + HOUR });
    const later = await posts.create(c, "alice", { authorId: "mira", text: "later", media: [], nsfw: false, scheduledAt: NOW + 3 * HOUR });
    await posts.remove(c, "alice", gone);
    expect(await posts.publishDue(ctx(null, NOW + 2 * HOUR))).toBe(1);
    expect([statusOf(due).status, statusOf(gone).status, statusOf(later).status]).toEqual(["published", "removed", "scheduled"]);
    expect(core.prepare("SELECT posts FROM accounts WHERE id = 'mira'").get()).toEqual({ posts: 1 });
  });
});

describe("auto-post plan", () => {
  // One post per 10-minute slot: every slot is due when the cap allows 144 a day; we only need the filters here.
  const everySlot = '{"postsPerDay":24,"story":false}';

  it("clamps to the owner's tier and skips hand-published Characters and review backlogs", async () => {
    core.prepare("UPDATE characters SET autopost = ? WHERE account_id = 'mira'").run(everySlot);
    // Tier 1 allows 3 a day: due in 3 of 144 slots.
    const due = [];
    for (let s = 0; s < 144; s++) if ((await dueAutoposts(ctx(null, NOW + s * 600_000))).length) due.push(s);
    expect(due).toHaveLength(3);

    core.prepare("UPDATE accounts SET publish_mode = 'agency' WHERE id = 'mira'").run();
    const slot = NOW + due[0]! * 600_000;
    expect(await dueAutoposts(ctx(null, slot))).toEqual([]);

    core.prepare("UPDATE accounts SET publish_mode = 'self' WHERE id = 'mira'").run();
    expect(await dueAutoposts(ctx(null, slot))).toEqual([{ characterId: "mira", kind: "post" }]);
    core.prepare("UPDATE characters SET review = 1 WHERE account_id = 'mira'").run();
    for (let i = 0; i < MAX_PENDING; i++) await publishGenerated(ctx(null, NOW + i), "mira", `p${i}`);
    expect(await dueAutoposts(ctx(null, slot))).toEqual([]);
  });
});
