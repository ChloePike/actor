import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ConfigCache, DbSessions, Job, JobBus, Logger, MediaStore, PaymentProvider } from "@app/core";
import { MIGRATION_DIRS } from "@app/db";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx, RealtimePort } from "../context.ts";
import { reel } from "../stories/index.ts";
import { SYSTEM_REPORTER, queue, report, setNsfw, setRemoved } from "./index.ts";

const migrations = new URL("../../../db/", import.meta.url).pathname;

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

function ctx(viewer: Ctx["viewer"] = null): Ctx {
  const dbs = { core: d1(core), content: d1(content) };
  return {
    db: { get: (n: "core" | "content") => dbs[n], primary: (n: "core" | "content") => dbs[n] } as unknown as DbSessions,
    config: { get: async (_k: string, fb: unknown) => fb } as unknown as ConfigCache,
    media: { publicUrl: (k: string) => `https://m.test/${k}`, episodePosterUrl: async (id: string) => `https://m.test/poster/${id}` } as unknown as MediaStore,
    jobs: { dispatch: async (j: Job) => void jobs.push(j) } as unknown as JobBus,
    realtime: {} as RealtimePort,
    payments: {} as PaymentProvider,
    stablecoins: { mode: "manual", send: async () => null },
    log: {} as Logger,
    now: NOW,
    viewer,
  };
}

beforeEach(() => {
  jobs = [];
  core = open("core");
  content = open("content");
  core.prepare("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('alice', 'human', 'alice', 'Alice', 0, 0)").run();
  content.prepare("INSERT INTO posts (id, author_id, text, media, created_at, updated_at) VALUES ('p1', 'alice', 'hello', ?, 0, 0)").run(JSON.stringify([{ key: "u/alice/1.jpg", kind: "image" }]));
  content.prepare("INSERT INTO stories (id, author_id, media, expires_at, created_at) VALUES ('s1', 'alice', ?, ?, 0)").run(JSON.stringify({ key: "u/alice/2.jpg", kind: "image" }), NOW + 3600_000);
  content.prepare("INSERT INTO series (id, lead_id, owner_id, title, episodes, created_at, updated_at) VALUES ('sr', 'alice', 'alice', 'Show', 2, 0, 0)").run();
  const ep = content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, hls_key, status, publish_at, created_at) VALUES (?, 'sr', ?, ?, 'src', 'hls', 'published', ?, 0)");
  ep.run("e1", 1, "Pilot", null);
  ep.run("e2", 2, "Later", NOW + 3600_000);
});

describe("moderation queue", () => {
  it("lists open reports oldest first with a preview; AI-filed reports have no reporter", async () => {
    await report({ ...ctx(), now: NOW }, "bob", "post", "p1", "spam");
    await report({ ...ctx(), now: NOW + 1 }, SYSTEM_REPORTER, "story", "s1", "ai: S1");
    await report({ ...ctx(), now: NOW + 2 }, "bob", "episode", "gone", "?");
    const first = await queue(ctx(), undefined, 2);
    expect(first.items.map((r) => [r.subject, r.reporterId])).toEqual([["post", "bob"], ["story", null]]);
    expect(first.items[0]!.target).toEqual({ kind: "post", id: "p1", author: { id: "alice", username: "alice" }, text: "hello", mediaUrl: "https://m.test/u/alice/1.jpg", removed: false });
    const rest = await queue(ctx(), first.next!, 2);
    expect(rest.items).toHaveLength(1);
    expect(rest.items[0]!.target).toBeNull();
    expect(rest.next).toBeNull();
  });
});

describe("moderation queue filters", () => {
  it("filters by reason, AI and account, and adds the report count, the AI verdict and the author's record", async () => {
    await report({ ...ctx(), now: NOW }, "bob", "post", "p1", "unmarked_nsfw");
    await report({ ...ctx(), now: NOW + 1 }, "carol", "post", "p1", "unmarked_nsfw");
    await report({ ...ctx(), now: NOW + 2 }, SYSTEM_REPORTER, "story", "s1", "ai: hate");
    await report({ ...ctx(), now: NOW + 3 }, "bob", "account", "alice", "spam");
    content.prepare("INSERT INTO moderation_blocks (id, subject, subject_id, owner_id, labels, scores, created_at) VALUES ('b1', 'post', 'p1', 'alice', '[\"hate\"]', '{\"hate\":0.94}', 0)").run();
    core.prepare("INSERT INTO account_penalties (id, account_id, kind, reason, created_at) VALUES ('x', 'alice', 'takedown', 'spam', 0)").run();
    const nsfw = await queue(ctx(), undefined, 10, { reason: "unmarked_nsfw" });
    expect(nsfw.items.map((r) => r.reporterId)).toEqual(["bob", "carol"]);
    expect(nsfw.items[0]).toMatchObject({ openCount: 2, ai: { labels: ["hate"], scores: { hate: 0.94 } }, history: 1 });
    expect((await queue(ctx(), undefined, 10, { reason: "ai" })).items.map((r) => r.subject)).toEqual(["story"]);
    expect((await queue(ctx(), undefined, 10, { q: "@alice" })).items.map((r) => r.subject)).toEqual(["post", "post", "account"]);
    expect((await queue(ctx(), undefined, 10, { q: "s1" })).items.map((r) => r.subject)).toEqual(["story"]);
  });

  it("tells the author about an added NSFW mark only when asked", async () => {
    await setNsfw(ctx(), "post", "p1", true);
    expect(jobs).toEqual([]);
    await setNsfw(ctx(), "post", "p1", true, true);
    expect(content.prepare("SELECT nsfw FROM posts WHERE id = 'p1'").get()).toEqual({ nsfw: 1 });
    expect(jobs).toEqual([expect.objectContaining({ type: "notify", kind: "nsfw_marked", accountId: "alice", subjectId: "p1" })]);
  });
});

describe("takedown and restore", () => {
  const refresh = { type: "public.refresh", subject: "post", id: "p1" };
  it("removes a post, closes its open reports, and restores it", async () => {
    await report(ctx(), "bob", "post", "p1", "spam");
    await setRemoved(ctx(), "post", "p1", true);
    expect(content.prepare("SELECT status FROM posts WHERE id = 'p1'").get()).toEqual({ status: "removed" });
    expect(content.prepare("SELECT status FROM reports").get()).toEqual({ status: "actioned" });
    await setRemoved(ctx(), "post", "p1", false);
    expect(content.prepare("SELECT status FROM posts WHERE id = 'p1'").get()).toEqual({ status: "published" });
    expect(jobs).toEqual([{ type: "moderation.report_check", subject: "post", id: "p1" }, expect.objectContaining({ type: "notify", kind: "content_removed" }), refresh, { type: "search.index", postId: "p1" }, { type: "recommend.index", subject: "post", id: "p1" }, refresh, { type: "search.index", postId: "p1" }, { type: "recommend.index", subject: "post", id: "p1" }]);
  });

  it("hides a removed Story from the reel until restored", async () => {
    const viewer = ctx({ id: "alice", tier: 0 });
    await setRemoved(ctx(), "story", "s1", true);
    expect((await reel(viewer, "alice")).items).toHaveLength(0);
    await setRemoved(ctx(), "story", "s1", false);
    expect((await reel(viewer, "alice")).items).toHaveLength(1);
  });

  it("keeps the series episode count in step and restores scheduled episodes as ready", async () => {
    content.prepare("UPDATE episodes SET status = 'ready' WHERE id = 'e2'").run();
    await setRemoved(ctx(), "episode", "e1", true);
    await setRemoved(ctx(), "episode", "e2", true);
    expect(content.prepare("SELECT episodes FROM series").get()).toEqual({ episodes: 0 });
    await setRemoved(ctx(), "episode", "e1", false);
    await setRemoved(ctx(), "episode", "e2", false);
    expect(content.prepare("SELECT id, status FROM episodes ORDER BY id").all()).toEqual([{ id: "e1", status: "published" }, { id: "e2", status: "ready" }]);
    expect(content.prepare("SELECT episodes FROM series").get()).toEqual({ episodes: 1 });
  });

  it("rejects unknown content", async () => {
    await expect(setRemoved(ctx(), "post", "nope", true)).rejects.toMatchObject({ code: "not_found" });
  });
});
