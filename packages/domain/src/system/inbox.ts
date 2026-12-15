/** Staff inbox: alerts filed under a console area, shown to the staff whose role holds that area. */
import { STAFF_AREAS, staffCan, type Page, type StaffArea, type StaffNotice, type StaffNoticeView, type StaffRole } from "@app/contracts";
import { idFloor, newId } from "@app/core";
import { batch, many, one, placeholders, run, stmt } from "@app/db";
import type { Ctx } from "../context.ts";

const UNREAD_CAP = 100;

export function areasOf(role: StaffRole): StaffArea[] {
  return (Object.keys(STAFF_AREAS) as StaffArea[]).filter((a) => staffCan(role, a));
}

export async function notifyStaff(ctx: Ctx, items: Array<{ area: StaffArea; notice: StaffNotice }>): Promise<void> {
  if (!items.length) return;
  const db = ctx.db.get("core");
  await batch(db, items.map(({ area, notice: { kind, ...data } }) => stmt(db, "INSERT INTO staff_notices (id, area, kind, data, created_at) VALUES (?, ?, ?, ?, ?)", newId(ctx.now), area, kind, JSON.stringify(data), ctx.now)));
}

async function readAt(ctx: Ctx, accountId: string): Promise<number> {
  return (await one<{ read_at: number }>(ctx.db.get("core"), "SELECT read_at FROM staff_inbox_reads WHERE account_id = ?", accountId))?.read_at ?? 0;
}

export async function staffInbox(ctx: Ctx, staff: { id: string; role: StaffRole }, cursor: string | undefined, limit: number): Promise<Page<StaffNoticeView>> {
  const areas = areasOf(staff.role);
  const [rows, seen] = await Promise.all([
    many<{ id: string; area: StaffArea; kind: StaffNotice["kind"]; data: string; created_at: number }>(
      ctx.db.get("core"),
      `SELECT id, area, kind, data, created_at FROM staff_notices WHERE area IN (${placeholders(areas.length)}) AND id < ? ORDER BY id DESC LIMIT ?`,
      ...areas, cursor ?? "~", limit + 1,
    ),
    readAt(ctx, staff.id),
  ]);
  const page = rows.slice(0, limit);
  return {
    items: page.map((r) => ({ ...(JSON.parse(r.data) as object), kind: r.kind, id: r.id, area: r.area, createdAt: r.created_at, unread: r.created_at > seen }) as StaffNoticeView),
    next: rows.length > limit ? page[page.length - 1]!.id : null,
  };
}

/** Notices newer than the last visit to the inbox, counted up to 100 */
export async function staffUnread(ctx: Ctx, staff: { id: string; role: StaffRole }): Promise<number> {
  const areas = areasOf(staff.role);
  const since = idFloor((await readAt(ctx, staff.id)) + 1);
  const r = await one<{ n: number }>(
    ctx.db.get("core"),
    `SELECT COUNT(*) AS n FROM (SELECT 1 FROM staff_notices WHERE area IN (${placeholders(areas.length)}) AND id >= ? LIMIT ${UNREAD_CAP})`,
    ...areas, since,
  );
  return r?.n ?? 0;
}

export async function markStaffInboxRead(ctx: Ctx, accountId: string): Promise<void> {
  await run(ctx.db.get("core"), "INSERT INTO staff_inbox_reads (account_id, read_at) VALUES (?, ?) ON CONFLICT(account_id) DO UPDATE SET read_at = MAX(read_at, excluded.read_at)", accountId, ctx.now);
}
