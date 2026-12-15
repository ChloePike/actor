import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MIGRATION_DIRS } from "./index.ts";

const root = new URL("../", import.meta.url).pathname;

describe("migrations", () => {
  for (const [name, dir] of Object.entries(MIGRATION_DIRS)) {
    it(`${name} applies cleanly`, () => {
      const db = new DatabaseSync(":memory:");
      for (const f of readdirSync(root + dir).sort()) db.exec(readFileSync(`${root}${dir}/${f}`, "utf8"));
      const tables = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number };
      expect(tables.n).toBeGreaterThan(3);
    });
  }

  it("deleting a note a gist was folded from deletes the gist, queues its vector delete and brings the rest back", () => {
    const db = new DatabaseSync(":memory:");
    for (const f of readdirSync(root + MIGRATION_DIRS.core).sort()) db.exec(readFileSync(`${root}${MIGRATION_DIRS.core}/${f}`, "utf8"));
    // No accounts rows: only the triggers are under test.
    db.exec("PRAGMA foreign_keys = OFF");
    const note = db.prepare("INSERT INTO memories (id, user_id, scope, text, merged_from, created_at, updated_at) VALUES (?, 'u', 'c', ?, ?, 0, 0)");
    note.run("a", "Had ramen for lunch.", null);
    note.run("b", "Had ramen for dinner.", null);
    note.run("other", "Owns a bike.", null);
    note.run("gist", "Had ramen for lunch and dinner.", JSON.stringify(["a", "b"]));
    const outbox = () => db.prepare("SELECT memory_id, op FROM vector_outbox ORDER BY memory_id").all();
    // Folded into the gist, the originals' vectors go.
    expect(outbox()).toEqual([
      { memory_id: "a", op: "delete" },
      { memory_id: "b", op: "delete" },
      { memory_id: "gist", op: "put" },
      { memory_id: "other", op: "put" },
    ]);
    db.exec("DELETE FROM vector_outbox");
    // Folded again: the new gist covers them, so the old gist going brings nothing back.
    note.run("gist2", "Had ramen twice; owns a bike.", JSON.stringify(["a", "b", "other"]));
    db.exec("DELETE FROM memories WHERE id = 'gist'");
    expect(outbox()).toEqual([
      { memory_id: "a", op: "delete" },
      { memory_id: "b", op: "delete" },
      { memory_id: "gist", op: "delete" },
      { memory_id: "gist2", op: "put" },
      { memory_id: "other", op: "delete" },
    ]);
    db.exec("DELETE FROM vector_outbox");
    db.exec("DELETE FROM memories WHERE id = 'a'");
    expect(db.prepare("SELECT id FROM memories ORDER BY id").all()).toEqual([{ id: "b" }, { id: "other" }]);
    expect(outbox()).toEqual([
      { memory_id: "a", op: "delete" },
      { memory_id: "b", op: "put" },
      { memory_id: "gist2", op: "delete" },
      { memory_id: "other", op: "put" },
    ]);
  });

  it("ledger transfer chain is all-or-nothing", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(readFileSync(`${root}migrations/commerce/0001_init.sql`, "utf8"));
    db.exec("INSERT INTO points_balance (account_id, balance, earnings, updated_at) VALUES ('a', 100, 0, 0)");
    const transfer = (points: number, key: string) => {
      db.exec("BEGIN");
      const r = db.prepare("UPDATE points_balance SET balance = balance - ? WHERE account_id = 'a' AND balance >= ?").run(points, points);
      db.prepare("INSERT INTO points_ledger (id, account_id, delta, bucket, reason, idem_key, created_at) SELECT ?, 'a', ?, 'balance', 'tip_sent', ?, 0 WHERE changes() = 1").run(`${key}1`, -points, `${key}:pay`);
      db.prepare("INSERT INTO points_balance (account_id, earnings, updated_at) SELECT 'b', ?, 0 WHERE changes() = 1 ON CONFLICT(account_id) DO UPDATE SET earnings = earnings + excluded.earnings").run(points);
      db.exec("COMMIT");
      return r.changes;
    };
    expect(transfer(60, "x")).toBe(1);
    expect(transfer(60, "y")).toBe(0);
    const rows = db.prepare("SELECT account_id, balance, earnings FROM points_balance ORDER BY account_id").all();
    expect(rows).toEqual([{ account_id: "a", balance: 40, earnings: 0 }, { account_id: "b", balance: 0, earnings: 60 }]);
  });
});
