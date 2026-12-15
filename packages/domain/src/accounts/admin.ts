/** Admin console lookups. Staff-only, so they read from the primary: a moderator acting on stale data is worse than a slower page. */
import { AUDIT_CATEGORIES, BLUE_TIER, type AdminAccountDetail, type AdminAccountRow, type AuditCategory, type AuditEntryView, type ConfigSaved, type Page } from "@app/contracts";
import { decodeCursor, encodeCursor } from "@app/core";
import { many, one, placeholders } from "@app/db";
import type { Ctx } from "../context.ts";
import type { AccountRow } from "./index.ts";

type ListRow = Pick<AccountRow, "id" | "kind" | "username" | "display_name" | "verified" | "tier" | "status" | "role" | "followers" | "created_at">;
const LIST_COLS = "id, kind, username, display_name, verified, tier, status, role, followers, created_at";

type BaseRow = Omit<AdminAccountRow, "points" | "characters">;

function toRow(r: ListRow): BaseRow {
  return { id: r.id, kind: r.kind, username: r.username, displayName: r.display_name, verified: r.verified, tier: r.tier, status: r.status, role: r.role, followers: r.followers, createdAt: r.created_at };
}

/** Adds the point balance and the number of owned Characters to a page of rows */
async function withCounts(ctx: Ctx, rows: BaseRow[]): Promise<AdminAccountRow[]> {
  if (!rows.length) return [];
  const ids = JSON.stringify(rows.map((r) => r.id));
  const [points, owned] = await Promise.all([
    many<{ account_id: string; balance: number }>(ctx.db.primary("commerce"), "SELECT account_id, balance FROM points_balance WHERE account_id IN (SELECT value FROM json_each(?))", ids),
    many<{ owner_id: string; n: number }>(ctx.db.primary("core"), "SELECT owner_id, COUNT(*) AS n FROM accounts INDEXED BY accounts_owner WHERE owner_id IN (SELECT value FROM json_each(?)) AND status <> 'deleted' GROUP BY owner_id", ids),
  ]);
  const p = new Map(points.map((r) => [r.account_id, r.balance]));
  const o = new Map(owned.map((r) => [r.owner_id, r.n]));
  return rows.map((r) => ({ ...r, points: p.get(r.id) ?? 0, characters: o.get(r.id) ?? 0 }));
}

export interface AdminAccountFilter {
  q?: string;
  kind?: AccountRow["kind"];
  status?: AccountRow["status"];
  flag?: "blue" | "gold" | "restricted";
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
  if (f.flag === "blue") where.push(`tier >= ${BLUE_TIER}`);
  else if (f.flag === "gold") where.push("verified = 'gold'");
  else if (f.flag === "restricted") {
    where.push("restricted_until > ?");
    args.push(ctx.now);
  }
  const q = f.q?.trim().toLowerCase();

  if (q && q.includes("@") && !q.startsWith("@")) {
    const ids = await many<{ account_id: string }>(db, "SELECT DISTINCT account_id FROM identities WHERE email = ? LIMIT 20", q);
    if (!ids.length) return { items: [], next: null };
    const rows = await many<ListRow>(db, `SELECT ${LIST_COLS} FROM accounts WHERE id IN (${placeholders(ids.length)}) ${where.length ? `AND ${where.join(" AND ")}` : ""}`, ...ids.map((i) => i.account_id), ...args);
    return { items: await withCounts(ctx, rows.map(toRow)), next: null };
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
    return { items: await withCounts(ctx, page.map(toRow)), next: rows.length > limit && last?.username ? encodeCursor([last.username]) : null };
  }

  if (c) {
    where.push("id < ?");
    args.push(c[0]);
  }
  const rows = await many<ListRow>(db, `SELECT ${LIST_COLS} FROM accounts ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`, ...args, limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await withCounts(ctx, page.map(toRow)), next: rows.length > limit && last ? encodeCursor([last.id]) : null };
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
export interface AuditFilter { actor?: string; action?: string; category?: AuditCategory; target?: string }

export async function auditLog(ctx: Ctx, f: AuditFilter, cursor: string | undefined, limit: number): Promise<Page<AuditEntryView>> {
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
  if (f.category) {
    // Areas are lowercase words; "." + 1 = "/" bounds each area's actions
    const areas = AUDIT_CATEGORIES[f.category];
    where.push(`(${areas.map(() => "(action >= ? AND action < ?)").join(" OR ")})`);
    for (const a of areas) params.push(`${a}.`, `${a}/`);
  }
  if (f.target) {
    where.push("target = ?");
    params.push(f.target);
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

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // Leading = + - @ would run as a formula in a spreadsheet
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** CSV of the filtered account list, at most `max` rows, in pages */
export async function* accountsCsv(ctx: Ctx, f: AdminAccountFilter, max: number): AsyncGenerator<string> {
  yield "id,username,display_name,kind,tier,verified,status,followers,points,characters,created_at\n";
  let cursor: string | undefined;
  let left = max;
  while (left > 0) {
    const page = await adminSearch(ctx, { ...f, cursor }, Math.min(100, left));
    yield page.items.map((r) => [r.id, r.username, r.displayName, r.kind, r.tier, r.verified, r.status, r.followers, r.points, r.characters, new Date(r.createdAt).toISOString()].map(csvCell).join(",")).join("\n") + (page.items.length ? "\n" : "");
    left -= page.items.length;
    if (!page.next) break;
    cursor = page.next;
  }
}

/** CSV of the filtered audit log, newest first, at most `max` rows, in pages */
export async function* auditCsv(ctx: Ctx, f: AuditFilter, max: number): AsyncGenerator<string> {
  yield "created_at,actor_id,actor,action,target,detail\n";
  let cursor: string | undefined;
  let left = max;
  while (left > 0) {
    const page = await auditLog(ctx, f, cursor, Math.min(500, left));
    yield page.items.map((e) => [new Date(e.createdAt).toISOString(), e.actorId, e.actorUsername, e.action, e.target, e.detail].map(csvCell).join(",")).join("\n") + (page.items.length ? "\n" : "");
    left -= page.items.length;
    if (!page.next) break;
    cursor = page.next;
  }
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
