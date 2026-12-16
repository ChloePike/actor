import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { storeNotifications, type Notice } from "./notify-batch.ts";
import type { Sql } from "./reply-queue.ts";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE notifications (id TEXT PRIMARY KEY, kind TEXT NOT NULL, actor_id TEXT NOT NULL, subject_id TEXT NOT NULL, created_at INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0)");
  const sql: Sql = {
    exec: (q, ...b) => {
      const stmt = db.prepare(q);
      const rows = /^\s*select/i.test(q) ? (stmt.all(...(b as never[])) as Record<string, unknown>[]) : (stmt.run(...(b as never[])), []);
      return { toArray: () => rows };
    },
  };
  return { db, sql };
}
const like = (i: number, post = "p1"): Notice => ({ id: `n${String(i).padStart(4, "0")}`, kind: "like", actorId: `a${i}`, subjectId: post, createdAt: i });
const opts = { cap: 500, dailyKinds: new Set(["points_low"]), dayMs: 86_400_000 };

describe("storeNotifications", () => {
  it("delivers a thousand likes of one post as one group and stores them all", () => {
    const { db, sql } = setup();
    const out = storeNotifications(sql, 0, Array.from({ length: 1000 }, (_, i) => like(i)), { ...opts, cap: 5000 });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ count: 1000, latest: { actorId: "a999" } });
    expect(db.prepare("SELECT COUNT(*) AS n FROM notifications").get()).toEqual({ n: 1000 });
  });

  it("keeps different posts and ungrouped kinds apart, and skips switched-off categories", () => {
    const { sql } = setup();
    const items: Notice[] = [like(1, "p1"), like(2, "p2"), { id: "n3", kind: "follow", actorId: "x", subjectId: "me", createdAt: 3 }, { id: "n4", kind: "follow", actorId: "y", subjectId: "me", createdAt: 4 }];
    expect(storeNotifications(sql, 0, items, opts).map((g) => g.count)).toEqual([1, 1, 1, 1]);
    expect(storeNotifications(setup().sql, 1 /* likes off */, items, opts).map((g) => g.latest.kind)).toEqual(["follow", "follow"]);
  });

  it("trims to the newest rows once per batch", () => {
    const { db, sql } = setup();
    storeNotifications(sql, 0, Array.from({ length: 30 }, (_, i) => like(i)), { ...opts, cap: 10 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM notifications").get()).toEqual({ n: 10 });
  });
});
