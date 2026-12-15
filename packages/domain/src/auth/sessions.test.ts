import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ConfigCache, DbSessions, JobBus, Logger, MediaStore, PaymentProvider } from "@app/core";
import { MIGRATION_DIRS } from "@app/db";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx, RealtimePort } from "../context.ts";
import { revokeOtherSessions, revokeSession, sessions } from "./index.ts";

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

function ctx(viewer: string): Ctx {
  const db = d1(core);
  return {
    db: { get: () => db, primary: () => db } as unknown as DbSessions,
    config: {} as ConfigCache,
    media: {} as MediaStore,
    jobs: {} as JobBus,
    realtime: {} as RealtimePort,
    payments: {} as PaymentProvider,
    stablecoins: { mode: "manual", send: async () => null },
    log: {} as Logger,
    now: NOW,
    viewer: { id: viewer, tier: 0 },
  };
}

beforeEach(() => {
  core = open("core");
  core.exec("INSERT INTO accounts (id, kind, created_at, updated_at) VALUES ('alice', 'human', 0, 0), ('bob', 'human', 0, 0)");
  const add = core.prepare("INSERT INTO sessions (id, account_id, token_hash, user_agent, created_at, last_used_at, expires_at, revoked_at) VALUES (?, ?, 'h', ?, 0, ?, ?, ?)");
  add.run("s_phone", "alice", "Phone", NOW - 10, NOW + 1000, null);
  add.run("s_laptop", "alice", "Laptop", NOW - 5, NOW + 1000, null);
  add.run("s_tablet", "alice", "Tablet", NOW - 20, NOW + 1000, null);
  add.run("s_revoked", "alice", "Old", NOW - 1, NOW + 1000, NOW - 1);
  add.run("s_expired", "alice", "Older", NOW - 2, NOW - 1, null);
  add.run("s_bob", "bob", "Bob", NOW, NOW + 1000, null);
});

describe("sessions", () => {
  it("lists live sessions by last use and marks the current one", async () => {
    const first = await sessions(ctx("alice"), "alice", "s_phone", undefined, 2);
    const second = await sessions(ctx("alice"), "alice", "s_phone", first.next ?? undefined, 2);
    expect([...first.items, ...second.items].map((s) => [s.id, s.current])).toEqual([
      ["s_laptop", false],
      ["s_phone", true],
      ["s_tablet", false],
    ]);
    expect(second.next).toBeNull();
  });

  it("revokes one session of the caller only", async () => {
    expect(await revokeSession(ctx("alice"), "alice", "s_bob")).toBe(false);
    expect(await revokeSession(ctx("alice"), "alice", "s_tablet")).toBe(true);
    expect(await revokeSession(ctx("alice"), "alice", "s_tablet")).toBe(false);
    expect((await sessions(ctx("alice"), "alice", null, undefined, 10)).items.map((s) => s.id)).toEqual(["s_laptop", "s_phone"]);
  });

  it("signs out every other device and reports which", async () => {
    expect((await revokeOtherSessions(ctx("alice"), "alice", "s_phone")).sort()).toEqual(["s_laptop", "s_tablet"]);
    expect((await sessions(ctx("alice"), "alice", "s_phone", undefined, 10)).items.map((s) => s.id)).toEqual(["s_phone"]);
    expect((await sessions(ctx("bob"), "bob", null, undefined, 10)).items.map((s) => s.id)).toEqual(["s_bob"]);
  });
});
