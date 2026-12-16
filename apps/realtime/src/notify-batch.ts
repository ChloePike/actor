import { notificationAllowed, notificationGroupKey } from "@app/domain/accounts";
import type { Sql } from "./reply-queue.ts";

export interface Notice {
  id: string;
  kind: string;
  actorId: string;
  subjectId: string;
  createdAt: number;
}

/** What to push to open sockets: the newest notice of each group and how many it stands for */
export interface Delivered {
  latest: Notice;
  count: number;
}

/** A stored row. A grouped row stands for `n` events: its id, actor and time are the newest event's. */
export interface NotificationRow {
  id: string;
  kind: string;
  actor_id: string;
  subject_id: string;
  created_at: number;
  read: number;
  n: number;
  actors: string;
}

/** Actors kept on a grouped row, newest first */
export const GROUP_ACTORS = 3;

/** Hub schema 4: grouped rows (`grp`, `n`, `actors`). Rows of earlier versions are folded into their groups once. */
export function migrateNotificationGroups(sql: Sql): void {
  sql.exec("ALTER TABLE notifications ADD COLUMN grp TEXT");
  sql.exec("ALTER TABLE notifications ADD COLUMN n INTEGER NOT NULL DEFAULT 1");
  sql.exec("ALTER TABLE notifications ADD COLUMN actors TEXT NOT NULL DEFAULT '[]'");
  const rows = sql.exec("SELECT id, kind, actor_id, subject_id, created_at, read FROM notifications ORDER BY id DESC").toArray() as unknown as NotificationRow[];
  const groups = new Map<string, { head: NotificationRow; ids: string[]; actors: string[]; read: number }>();
  for (const r of rows) {
    const key = notificationGroupKey(r.kind, r.actor_id, r.subject_id);
    if (!key) continue;
    const g = groups.get(key);
    if (!g) groups.set(key, { head: r, ids: [r.id], actors: [r.actor_id], read: r.read });
    else {
      g.ids.push(r.id);
      if (!g.actors.includes(r.actor_id)) g.actors.push(r.actor_id);
      if (!r.read) g.read = 0;
    }
  }
  for (const [key, g] of groups) {
    sql.exec(`DELETE FROM notifications WHERE id IN (${g.ids.map(() => "?").join(",")})`, ...g.ids);
    sql.exec(
      "INSERT INTO notifications (id, kind, actor_id, subject_id, created_at, read, grp, n, actors) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      g.head.id, g.head.kind, g.head.actor_id, g.head.subject_id, g.head.created_at, g.read, key, g.ids.length, JSON.stringify(g.actors.slice(0, GROUP_ACTORS)),
    );
  }
  sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS notifications_grp ON notifications (grp)");
}

/**
 * Stores a batch of notifications for one account with one trim. Groupable kinds (likes of one post, reposts, likes of
 * a comment, a Character's queued posts) are one row per group: a new event moves the row to the top, counts it, keeps
 * the last few actors and makes it unread again, so a viral post takes one slot of the cap instead of thousands. An
 * event older than the row's newest (a redelivery) is not counted. Returns one delivery per group touched, for the
 * frames.
 */
export function storeNotifications(sql: Sql, notifyOff: number, items: Notice[], opts: { cap: number; dailyKinds: ReadonlySet<string>; dayMs: number }): Delivered[] {
  const groups = new Map<string, Delivered>();
  for (const n of [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (!notificationAllowed(notifyOff, n.kind)) continue;
    if (opts.dailyKinds.has(n.kind) && sql.exec("SELECT 1 FROM notifications WHERE kind = ? AND created_at > ? LIMIT 1", n.kind, n.createdAt - opts.dayMs).toArray().length) continue;
    const grp = notificationGroupKey(n.kind, n.actorId, n.subjectId);
    if (grp) {
      const row = sql.exec("SELECT id, actors FROM notifications WHERE grp = ?", grp).toArray()[0];
      if (!row) {
        sql.exec("INSERT OR IGNORE INTO notifications (id, kind, actor_id, subject_id, created_at, grp, n, actors) VALUES (?, ?, ?, ?, ?, ?, 1, ?)", n.id, n.kind, n.actorId, n.subjectId, n.createdAt, grp, JSON.stringify([n.actorId]));
      } else if ((row.id as string) < n.id) {
        const actors = [n.actorId, ...(JSON.parse(row.actors as string) as string[]).filter((a) => a !== n.actorId)].slice(0, GROUP_ACTORS);
        sql.exec("UPDATE notifications SET id = ?, actor_id = ?, subject_id = ?, created_at = ?, read = 0, n = n + 1, actors = ? WHERE grp = ?", n.id, n.actorId, n.subjectId, n.createdAt, JSON.stringify(actors), grp);
      } else continue;
    } else sql.exec("INSERT OR IGNORE INTO notifications (id, kind, actor_id, subject_id, created_at) VALUES (?, ?, ?, ?, ?)", n.id, n.kind, n.actorId, n.subjectId, n.createdAt);
    const key = grp ?? n.id;
    const g = groups.get(key);
    if (g) {
      g.count++;
      g.latest = n;
    } else groups.set(key, { latest: n, count: 1 });
  }
  if (groups.size) sql.exec(`DELETE FROM notifications WHERE id IN (SELECT id FROM notifications ORDER BY id DESC LIMIT -1 OFFSET ${opts.cap})`);
  return [...groups.values()];
}
