import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { MIGRATION_DIRS } from "@app/db";
import { describe, expect, it } from "vitest";
import { testCtx, testEnv } from "../testing/index.ts";
import { markStaffInboxRead, notifyStaff, staffInbox, staffUnread } from "./index.ts";

const T0 = Date.parse("2026-12-10T12:00:00Z");
const dir = new URL(`../../../db/${MIGRATION_DIRS.core}`, import.meta.url).pathname;

describe("core/0025 staff roles", () => {
  it("widens the role CHECK and keeps the rows, columns, indexes and references of accounts", () => {
    const files = readdirSync(dir).sort();
    const at = files.findIndex((f) => f.startsWith("0025_"));
    const db = new DatabaseSync(":memory:");
    for (const f of files.slice(0, at)) db.exec(readFileSync(`${dir}/${f}`, "utf8"));
    const add = db.prepare("INSERT INTO accounts (id, kind, username, role, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)");
    add.run("a1", "human", "boss", "admin", null);
    add.run("m1", "human", "mod", "moderator", null);
    add.run("c1", "character", "char", null, "a1");
    db.prepare("INSERT INTO characters (account_id, created_at, updated_at) VALUES ('c1', 1, 1)").run();
    const columns = () => (db.prepare("PRAGMA table_info(accounts)").all() as Array<{ name: string }>).map((c) => c.name).sort();
    const indexes = () => (db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'accounts' ORDER BY name").all() as unknown[]);
    const [cols, idx] = [columns(), indexes()];

    for (const f of files.slice(at, at + 1)) db.exec(readFileSync(`${dir}/${f}`, "utf8"));
    expect(columns()).toEqual(cols);
    expect(indexes()).toEqual(idx);
    expect(db.prepare("SELECT id, role, owner_id FROM accounts ORDER BY id").all().map((r) => ({ ...r }))).toEqual([
      { id: "a1", role: "admin", owner_id: null },
      { id: "c1", role: null, owner_id: "a1" },
      { id: "m1", role: "moderator", owner_id: null },
    ]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM characters").get()).toEqual({ n: 1 });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.prepare("UPDATE accounts SET role = 'finance' WHERE id = 'm1'").run();
    db.prepare("UPDATE accounts SET role = 'config' WHERE id = 'm1'").run();
    expect(() => db.prepare("UPDATE accounts SET role = 'owner' WHERE id = 'm1'").run()).toThrow(/CHECK/);
  });
});

describe("staff inbox", () => {
  it("shows a notice to the roles holding its area, with unread until the inbox is visited", async () => {
    const env = testEnv();
    const notice = { kind: "cost_total" as const, day: "2026-12-10", cost: 12000, limit: 10000 };
    await notifyStaff(testCtx(env, null, T0), [{ area: "costs", notice }]);
    const at = (t: number) => testCtx(env, null, t);
    const cfg = { id: "cfg", role: "config" as const };
    const fin = { id: "fin", role: "finance" as const };
    const admin = { id: "adm", role: "admin" as const };

    expect((await staffInbox(at(T0), fin, undefined, 10)).items).toEqual([]);
    expect(await staffUnread(at(T0), fin)).toBe(0);
    const page = await staffInbox(at(T0), cfg, undefined, 10);
    expect(page.items).toEqual([{ ...notice, id: expect.any(String), area: "costs", createdAt: T0, unread: true }]);
    expect(await staffUnread(at(T0), cfg)).toBe(1);
    expect(await staffUnread(at(T0), admin)).toBe(1);

    await markStaffInboxRead(at(T0 + 1000), cfg.id);
    expect(await staffUnread(at(T0 + 1000), cfg)).toBe(0);
    expect((await staffInbox(at(T0 + 1000), cfg, undefined, 10)).items[0]!.unread).toBe(false);
    expect(await staffUnread(at(T0 + 1000), admin)).toBe(1);

    await notifyStaff(at(T0 + 2000), [{ area: "costs", notice: { ...notice, kind: "cost_character", character: { id: "c1", username: "char" } } }]);
    expect(await staffUnread(at(T0 + 2000), cfg)).toBe(1);
    const first = await staffInbox(at(T0 + 2000), cfg, undefined, 1);
    expect(first.items.map((n) => n.kind)).toEqual(["cost_character"]);
    const second = await staffInbox(at(T0 + 2000), cfg, first.next!, 1);
    expect([second.items.map((n) => n.kind), second.next]).toEqual([["cost_total"], null]);
  });
});
