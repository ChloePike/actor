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
