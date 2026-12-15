import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { AppError, type ConfigCache, type DbSessions, type JobBus, type Logger, type MediaStore, type PaymentProvider } from "@app/core";
import { MIGRATION_DIRS } from "@app/db";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx, RealtimePort } from "../context.ts";
import { create, markSeen, quota, reel, remove } from "./index.ts";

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
let core: DatabaseSync;
let content: DatabaseSync;

function ctx(viewer: Ctx["viewer"], now = NOW): Ctx {
  const dbs = { core: d1(core), content: d1(content) };
  const config: Record<string, unknown> = { tiers: { "0": { storiesPerDay: 1 }, "1": { storiesPerDay: 3 } } };
  return {
    db: { get: (n: "core" | "content") => dbs[n], primary: (n: "core" | "content") => dbs[n] } as unknown as DbSessions,
    config: { get: async (k: string, fb: unknown) => config[k] ?? fb } as unknown as ConfigCache,
    media: { publicUrl: (k: string) => `https://m.test/${k}` } as MediaStore,
    jobs: {} as JobBus,
    realtime: {} as RealtimePort,
    payments: {} as PaymentProvider,
    log: {} as Logger,
    now,
    viewer,
  };
}

const image = (owner: string, n = 1) => ({ key: `u/${owner}/${n}.jpg`, kind: "image" as const, width: 1080, height: 1920 });

beforeEach(() => {
  core = open("core");
  content = open("content");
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
});
