import { notificationAllowed, notificationGroupedBySubject } from "@app/domain/accounts";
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

/**
 * Stores a batch of notifications for one account with one trim, and folds the ones the inbox shows as a group
 * (likes of one post) into one delivery each, so a viral post costs the hub one write pass and one frame per batch
 * instead of one per like. Every row is still stored: the list groups them when it is read.
 */
export function storeNotifications(sql: Sql, notifyOff: number, items: Notice[], opts: { cap: number; dailyKinds: ReadonlySet<string>; dayMs: number }): Delivered[] {
  const groups = new Map<string, Delivered>();
  for (const n of items) {
    if (!notificationAllowed(notifyOff, n.kind)) continue;
    if (opts.dailyKinds.has(n.kind) && sql.exec("SELECT 1 FROM notifications WHERE kind = ? AND created_at > ? LIMIT 1", n.kind, n.createdAt - opts.dayMs).toArray().length) continue;
    sql.exec("INSERT OR IGNORE INTO notifications (id, kind, actor_id, subject_id, created_at) VALUES (?, ?, ?, ?, ?)", n.id, n.kind, n.actorId, n.subjectId, n.createdAt);
    const key = notificationGroupedBySubject(n.kind) ? `${n.kind}:${n.subjectId}` : n.id;
    const g = groups.get(key);
    if (g) {
      g.count++;
      g.latest = n;
    } else groups.set(key, { latest: n, count: 1 });
  }
  if (groups.size) sql.exec(`DELETE FROM notifications WHERE id IN (SELECT id FROM notifications ORDER BY id DESC LIMIT -1 OFFSET ${opts.cap})`);
  return [...groups.values()];
}
