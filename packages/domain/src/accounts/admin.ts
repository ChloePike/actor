/** Admin console lookups. Staff-only, so they read from the primary: a moderator acting on stale data is worse than a slower page. */
import type { AdminAccountDetail, AdminAccountRow, AuditEntryView, ConfigSaved, Page } from "@app/contracts";
import { decodeCursor, encodeCursor } from "@app/core";
import { many, one, placeholders } from "@app/db";
import type { Ctx } from "../context.ts";
import type { AccountRow } from "./index.ts";

type ListRow = Pick<AccountRow, "id" | "kind" | "username" | "display_name" | "verified" | "tier" | "status" | "role" | "followers" | "created_at">;
const LIST_COLS = "id, kind, username, display_name, verified, tier, status, role, followers, created_at";

function toRow(r: ListRow): AdminAccountRow {
  return { id: r.id, kind: r.kind, username: r.username, displayName: r.display_name, verified: r.verified, tier: r.tier, status: r.status, role: r.role, followers: r.followers, createdAt: r.created_at };
}

export interface AdminAccountFilter {
  q?: string;
  kind?: AccountRow["kind"];
  status?: AccountRow["status"];
  cursor?: string;
}

/**
 * - email: exact match on identities (one page, an email maps to few accounts)
 * - text: exact account ID or username prefix on the unique index, cursor = username
 * - none: newest first, cursor = id
 */
export async function adminSearch(ctx: Ctx, f: AdminAccountFilter, limit: number): Promise<Page<AdminAccountRow>> {
  const db = ctx.db.primary("core");
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.kind) {
    where.push("kind = ?");
    args.push(f.kind);
  }
  if (f.status) {
    where.push("status = ?");
    args.push(f.status);
  }
  const q = f.q?.trim().toLowerCase();

  if (q && q.includes("@") && !q.startsWith("@")) {
    const ids = await many<{ account_id: string }>(db, "SELECT DISTINCT account_id FROM identities WHERE email = ? LIMIT 20", q);
    if (!ids.length) return { items: [], next: null };
    const rows = await many<ListRow>(db, `SELECT ${LIST_COLS} FROM accounts WHERE id IN (${placeholders(ids.length)}) ${where.length ? `AND ${where.join(" AND ")}` : ""}`, ...ids.map((i) => i.account_id), ...args);
    return { items: rows.map(toRow), next: null };
  }

  const c = decodeCursor(f.cursor);
  if (q) {
    const handle = q.replace(/^@/, "");
    // Usernames are [a-z0-9_], all of which sort below "~".
    where.push("(id = ? OR (username >= ? AND username < ?))");
    args.push(handle, handle, `${handle}~`);
    if (c) {
      where.push("username > ?");
      args.push(c[0]);
    }
    const rows = await many<ListRow>(db, `SELECT ${LIST_COLS} FROM accounts WHERE ${where.join(" AND ")} ORDER BY username LIMIT ?`, ...args, limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map(toRow), next: rows.length > limit && last?.username ? encodeCursor([last.username]) : null };
  }

  if (c) {
    where.push("id < ?");
    args.push(c[0]);
  }
  const rows = await many<ListRow>(db, `SELECT ${LIST_COLS} FROM accounts ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`, ...args, limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: page.map(toRow), next: rows.length > limit && last ? encodeCursor([last.id]) : null };
}

/** Core-database part of the account detail; the route adds points, creator status and report count from their modules. */
export async function adminDetail(ctx: Ctx, id: string): Promise<Omit<AdminAccountDetail, "points" | "creator" | "openReports"> | null> {
  const db = ctx.db.primary("core");
  const a = await one<ListRow & { birthday: string | null; owner_id: string | null }>(db, `SELECT ${LIST_COLS}, birthday, owner_id FROM accounts WHERE id = ?`, id);
  if (!a) return null;
  const [emails, owned, ch, owner] = await Promise.all([
    many<{ email: string }>(db, "SELECT DISTINCT email FROM identities WHERE account_id = ? AND email IS NOT NULL", id),
    one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM accounts WHERE owner_id = ?", id),
    a.kind === "character"
      ? one<{ review_status: "pending" | "approved" | "rejected"; review_note: string | null; nsfw: number }>(db, "SELECT review_status, review_note, nsfw FROM characters WHERE account_id = ?", id)
      : Promise.resolve(null),
    a.owner_id ? one<{ id: string; username: string | null }>(db, "SELECT id, username FROM accounts WHERE id = ?", a.owner_id) : Promise.resolve(null),
  ]);
  return {
    ...toRow(a),
    emails: emails.map((e) => e.email),
    birthday: a.birthday,
    characters: owned?.n ?? 0,
    character: ch ? { owner, reviewStatus: ch.review_status, reviewNote: ch.review_note, nsfw: !!ch.nsfw } : null,
  };
}

/** Usernames for a set of account IDs (admin tables show handles, not IDs) */
export async function usernames(ctx: Ctx, ids: string[]): Promise<Map<string, string | null>> {
  const uniq = [...new Set(ids)];
  const out = new Map<string, string | null>();
  // D1 binds at most 100 parameters per statement
  for (let i = 0; i < uniq.length; i += 100) {
    const chunk = uniq.slice(i, i + 100);
    const rows = await many<{ id: string; username: string | null }>(ctx.db.get("core"), `SELECT id, username FROM accounts WHERE id IN (${placeholders(chunk.length)})`, ...chunk);
    for (const r of rows) out.set(r.id, r.username);
  }
  return out;
}

const ACCOUNT_ID = /^[0-9a-z]{20}$/;

/**
 * Audit log, newest first. An action without a dot is an area: "config" matches "config.set" and "config.delete"
 * as one index range (audit_log_action). An actor that matches no account yields an empty page.
 */
export async function auditLog(ctx: Ctx, f: { actor?: string; action?: string }, cursor: string | undefined, limit: number): Promise<Page<AuditEntryView>> {
  const db = ctx.db.primary("core");
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.actor) {
    const handle = f.actor.replace(/^@/, "").toLowerCase();
    const id = ACCOUNT_ID.test(f.actor) ? f.actor : (await one<{ id: string }>(db, "SELECT id FROM accounts WHERE username = ?", handle))?.id;
    if (!id) return { items: [], next: null };
    where.push("actor_id = ?");
    params.push(id);
  }
  if (f.action) {
    if (f.action.includes(".")) {
      where.push("action = ?");
      params.push(f.action);
    } else {
      // "." + 1 = "/": every action that starts with "<area>."
      where.push("action >= ? AND action < ?");
      params.push(`${f.action}.`, `${f.action}/`);
    }
  }
  const c = decodeCursor(cursor);
  if (c) {
    where.push("id < ?");
    params.push(c[0]);
  }
  const rows = await many<{ id: string; actor_id: string; action: string; target: string | null; detail: string | null; created_at: number }>(
    db,
    `SELECT id, actor_id, action, target, detail, created_at FROM audit_log ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`,
    ...params, limit + 1,
  );
  const page = rows.slice(0, limit);
  const names = await usernames(ctx, page.map((r) => r.actor_id));
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({ id: r.id, actorId: r.actor_id, actorUsername: names.get(r.actor_id) ?? null, action: r.action, target: r.target, detail: r.detail, createdAt: r.created_at })),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}

/** The latest audited change ("config.set" or "config.delete") of any of these config keys, for a page's "saved" line */
export async function configSaved(ctx: Ctx, keys: string[]): Promise<ConfigSaved | null> {
  const r = await one<{ actor_id: string; created_at: number }>(
    ctx.db.primary("core"),
    `SELECT actor_id, created_at FROM audit_log INDEXED BY audit_log_action WHERE action IN ('config.set', 'config.delete') ${keys.length ? `AND target IN (${placeholders(keys.length)})` : ""} ORDER BY id DESC LIMIT 1`,
    ...keys,
  );
  if (!r) return null;
  return { at: r.created_at, by: { id: r.actor_id, username: (await usernames(ctx, [r.actor_id])).get(r.actor_id) ?? null } };
}
