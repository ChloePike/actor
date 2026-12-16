import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrateNotificationGroups, storeNotifications, type Notice } from "./notify-batch.ts";
import type { Sql } from "./reply-queue.ts";

function setup(grouped = true) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE notifications (id TEXT PRIMARY KEY, kind TEXT NOT NULL, actor_id TEXT NOT NULL, subject_id TEXT NOT NULL, created_at INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0)");
  const sql: Sql = {
    exec: (q, ...b) => {
      const stmt = db.prepare(q);
      const rows = /^\s*select/i.test(q) ? (stmt.all(...(b as never[])) as Record<string, unknown>[]) : (stmt.run(...(b as never[])), []);
      return { toArray: () => rows };
    },
  };
  if (grouped) migrateNotificationGroups(sql);
  return { db, sql };
}
const like = (i: number, post = "p1"): Notice => ({ id: `n${String(i).padStart(4, "0")}`, kind: "like", actorId: `a${i}`, subjectId: post, createdAt: i });
const opts = { cap: 500, dailyKinds: new Set(["points_low"]), dayMs: 86_400_000 };

describe("storeNotifications", () => {
  it("delivers a thousand likes of one post as one group stored in one row", () => {
    const { db, sql } = setup();
    const out = storeNotifications(sql, 0, Array.from({ length: 1000 }, (_, i) => like(i)), opts);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ count: 1000, latest: { actorId: "a999" } });
    expect(db.prepare("SELECT id, actor_id, n, actors FROM notifications").all()).toEqual([{ id: "n0999", actor_id: "a999", n: 1000, actors: '["a999","a998","a997"]' }]);
  });

  it("keeps different posts and ungrouped kinds apart, and skips switched-off categories", () => {
    const { sql } = setup();
    const items: Notice[] = [like(1, "p1"), like(2, "p2"), { id: "n3", kind: "follow", actorId: "x", subjectId: "me", createdAt: 3 }, { id: "n4", kind: "follow", actorId: "y", subjectId: "me", createdAt: 4 }];
    expect(storeNotifications(sql, 0, items, opts).map((g) => g.count)).toEqual([1, 1, 1, 1]);
    expect(storeNotifications(setup().sql, 1 /* likes off */, items, opts).map((g) => g.latest.kind)).toEqual(["follow", "follow"]);
  });

  it("a viral post does not push other notifications out of the cap", () => {
    const { db, sql } = setup();
    const o = { ...opts, cap: 10 };
    storeNotifications(sql, 0, Array.from({ length: 5 }, (_, i) => ({ id: `f${i}`, kind: "follow", actorId: `u${i}`, subjectId: "me", createdAt: i })), o);
    storeNotifications(sql, 0, Array.from({ length: 300 }, (_, i) => like(100 + i)), o);
    expect(db.prepare("SELECT COUNT(*) AS n FROM notifications").get()).toEqual({ n: 6 });
  });

  it("a new like on a read group moves it to the top, unread again, and a redelivery is not counted", () => {
    const { db, sql } = setup();
    storeNotifications(sql, 0, [like(1), like(2)], opts);
    db.exec("UPDATE notifications SET read = 1");
    storeNotifications(sql, 0, [like(2)], opts);
    expect(db.prepare("SELECT n, read FROM notifications").get()).toEqual({ n: 2, read: 1 });
    storeNotifications(sql, 0, [like(3)], opts);
    expect(db.prepare("SELECT id, n, read FROM notifications").all()).toEqual([{ id: "n0003", n: 3, read: 0 }]);
  });

  it("groups a Character's queued posts and counts reposts apart from likes", () => {
    const { db, sql } = setup();
    const q = (i: number, subject: string): Notice => ({ id: `q${i}`, kind: "queue_pending", actorId: "noa", subjectId: subject, createdAt: i });
    storeNotifications(sql, 0, [q(1, "s1"), q(2, "s2"), like(3), { ...like(4), kind: "repost" }], opts);
    expect(db.prepare("SELECT kind, subject_id, n FROM notifications ORDER BY id").all()).toEqual([
      { kind: "like", subject_id: "p1", n: 1 },
      { kind: "repost", subject_id: "p1", n: 1 },
      { kind: "queue_pending", subject_id: "s2", n: 2 },
    ]);
  });

  it("trims to the newest rows once per batch", () => {
    const { db, sql } = setup();
    storeNotifications(sql, 0, Array.from({ length: 30 }, (_, i) => like(i, `p${i}`)), { ...opts, cap: 10 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM notifications").get()).toEqual({ n: 10 });
  });
});

describe("migrateNotificationGroups", () => {
  it("folds old one-row-per-event rows into groups, unread when any row was", () => {
    const { db, sql } = setup(false);
    const add = (id: string, kind: string, actor: string, subject: string, read: number) =>
      db.prepare("INSERT INTO notifications (id, kind, actor_id, subject_id, created_at, read) VALUES (?, ?, ?, ?, 1, ?)").run(id, kind, actor, subject, read);
    add("n1", "like", "a", "p1", 1);
    add("n2", "like", "b", "p1", 0);
    add("n3", "like", "a", "p1", 1);
    add("n4", "follow", "c", "me", 1);
    add("n5", "like", "a", "p2", 1);
    migrateNotificationGroups(sql);
    expect(db.prepare("SELECT id, kind, n, read, actors FROM notifications ORDER BY id").all()).toEqual([
      { id: "n3", kind: "like", n: 3, read: 0, actors: '["a","b"]' },
      { id: "n4", kind: "follow", n: 1, read: 1, actors: "[]" },
      { id: "n5", kind: "like", n: 1, read: 1, actors: '["a"]' },
    ]);
    storeNotifications(sql, 0, [{ id: "n6", kind: "like", actorId: "z", subjectId: "p1", createdAt: 6 }], opts);
    expect(db.prepare("SELECT n FROM notifications WHERE kind = 'like' AND subject_id = 'p1'").get()).toEqual({ n: 4 });
  });
});
