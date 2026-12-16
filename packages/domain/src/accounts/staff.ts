/** Reserved usernames and staff roles (admin console, System). */
import type { Page, ReservedUsernameView, StaffRole, StaffView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor } from "@app/core";
import { many, one, run } from "@app/db";
import type { Ctx } from "../context.ts";

/**
 * A username someone may take: not in use by another account and not reserved. Staff creating official Characters
 * pass `allowReserved`.
 */
export async function assertUsernameFree(ctx: Ctx, username: string, opts: { exceptId?: string; allowReserved?: boolean } = {}): Promise<void> {
  const db = ctx.db.get("core");
  const [taken, reserved] = await Promise.all([
    one(db, "SELECT 1 FROM accounts WHERE username = ? AND id IS NOT ?", username, opts.exceptId ?? null),
    opts.allowReserved ? null : one(db, "SELECT 1 FROM reserved_usernames WHERE name = ?", username),
  ]);
  if (taken) throw new AppError("conflict", "username taken");
  if (reserved) throw new AppError("username_reserved");
}

export async function isReserved(ctx: Ctx, username: string): Promise<boolean> {
  return !!(await one(ctx.db.get("core"), "SELECT 1 FROM reserved_usernames WHERE name = ?", username));
}

/** Reserved names in name order; cursor = the last name. */
export async function reservedNames(ctx: Ctx, q: string, cursor: string | undefined, limit: number): Promise<Page<ReservedUsernameView>> {
  const c = decodeCursor(cursor);
  const prefix = q.trim().toLowerCase().replace(/^@/, "");
  const rows = await many<{ name: string; note: string | null; created_by: string; created_at: number }>(
    ctx.db.primary("core"),
    `SELECT name, note, created_by, created_at FROM reserved_usernames WHERE name >= ? AND name < ? ${c ? "AND name > ?" : ""} ORDER BY name LIMIT ?`,
    prefix,
    `${prefix}~`,
    ...(c ? [c[0], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({ name: r.name, note: r.note, createdBy: r.created_by, createdAt: r.created_at })),
    next: rows.length > limit && last ? encodeCursor([last.name]) : null,
  };
}

/** Reserving a name someone already holds is allowed: it stops the name from being taken again once released. */
export async function reserve(ctx: Ctx, actorId: string, name: string, note: string | null): Promise<void> {
  await run(ctx.db.primary("core"), "INSERT INTO reserved_usernames (name, note, created_by, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET note = excluded.note", name, note, actorId, ctx.now);
}

export async function release(ctx: Ctx, name: string): Promise<void> {
  await run(ctx.db.primary("core"), "DELETE FROM reserved_usernames WHERE name = ?", name);
}

/** An account by id or "@username" (staff tools take either). */
export async function resolveRef(ctx: Ctx, ref: string): Promise<{ id: string; username: string | null; kind: "human" | "character" } | null> {
  const r = ref.trim();
  const sql = r.startsWith("@") ? "SELECT id, username, kind FROM accounts WHERE username = ?" : "SELECT id, username, kind FROM accounts WHERE id = ? OR username = ?";
  const args = r.startsWith("@") ? [r.slice(1).toLowerCase()] : [r, r.toLowerCase()];
  return one(ctx.db.primary("core"), sql, ...args);
}

export async function staff(ctx: Ctx): Promise<StaffView[]> {
  const rows = await many<{ id: string; username: string | null; display_name: string; role: StaffRole; last: number | null; tfa: number }>(
    ctx.db.primary("core"),
    `SELECT a.id, a.username, a.display_name, a.role, (SELECT MAX(last_used_at) FROM sessions s WHERE s.account_id = a.id) AS last,
       EXISTS (SELECT 1 FROM staff_factors f WHERE f.account_id = a.id AND f.enabled_at IS NOT NULL) AS tfa
       FROM accounts a WHERE a.role IS NOT NULL ORDER BY a.role, a.username`,
  );
  return rows.map((r) => ({ id: r.id, username: r.username, displayName: r.display_name, role: r.role, lastActiveAt: r.last, twoFactor: !!r.tfa }));
}

/**
 * Grant, change or remove a staff role. Only active human accounts can be staff; an admin cannot change their own
 * role, so the console always keeps at least the admin doing the change.
 */
export async function setStaffRole(ctx: Ctx, actorId: string, accountId: string, role: StaffRole | null): Promise<{ from: StaffRole | null }> {
  if (accountId === actorId) throw new AppError("forbidden");
  const db = ctx.db.primary("core");
  const a = await one<{ kind: string; status: string; role: StaffRole | null }>(db, "SELECT kind, status, role FROM accounts WHERE id = ?", accountId);
  if (!a) throw new AppError("not_found");
  if (role && (a.kind !== "human" || a.status !== "active")) throw new AppError("conflict");
  await run(db, "UPDATE accounts SET role = ?, updated_at = ? WHERE id = ?", role, ctx.now, accountId);
  return { from: a.role };
}
