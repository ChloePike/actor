/** Admin console: the Character list, staff pause of auto-production, the official mark, official Characters. */
import type { AdminCharacterRow, CostBudget, Page } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, many, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import * as analytics from "../analytics/index.ts";
import type { Ctx } from "../context.ts";

type Row = {
  id: string;
  username: string | null;
  display_name: string;
  owner_id: string | null;
  followers: number;
  publish_mode: "self" | "agency" | null;
  status: AdminCharacterRow["status"];
  created_at: number;
  official: number;
  autopost: string;
  production_paused_at: number | null;
};

const COLS = "a.id, a.username, a.display_name, a.owner_id, a.followers, a.publish_mode, a.status, a.created_at, c.official, c.autopost, c.production_paused_at";

/**
 * Newest first (accounts_kind_created), cursor = (created_at, id). "@name" or a name prefix searches usernames;
 * "over_budget" lists today's Characters above the per-Character budget, costliest first, on one page.
 */
export async function adminList(ctx: Ctx, f: { q?: string; filter: "all" | "official" | "user" | "paused" | "over_budget"; cursor?: string }, limit: number): Promise<Page<AdminCharacterRow>> {
  const db = ctx.db.primary("core");
  const budget = { ...analytics.DEFAULT_BUDGET, ...(await ctx.config.get<Partial<CostBudget>>("ai.budget", {})) };
  const cap = Math.round(budget.perCharacterDailyUsd * 100);
  if (f.filter === "over_budget") {
    const today = analytics.utcDay(ctx.now);
    const over = await many<{ character_id: string }>(db, "SELECT character_id FROM character_cost_daily WHERE day = ? AND cost_micros > ? ORDER BY cost_micros DESC LIMIT 100", today, Math.round(budget.perCharacterDailyUsd * 1e6));
    if (!over.length || cap <= 0) return { items: [], next: null };
    const rows = await many<Row>(db, `SELECT ${COLS} FROM json_each(?) j JOIN accounts a ON a.id = j.value JOIN characters c ON c.account_id = a.id`, JSON.stringify(over.map((o) => o.character_id)));
    return { items: await toRows(ctx, rows, cap), next: null };
  }
  const where = ["a.kind = 'character'"];
  const args: unknown[] = [];
  const q = f.q?.trim().toLowerCase().replace(/^@/, "");
  if (q) (where.push("(a.id = ? OR (a.username >= ? AND a.username < ?))"), args.push(q, q, `${q}~`));
  if (f.filter === "official") where.push("c.official = 1");
  if (f.filter === "user") where.push("c.official = 0");
  if (f.filter === "paused") where.push("c.production_paused_at IS NOT NULL");
  const c = decodeCursor(f.cursor);
  if (c) (where.push("(a.created_at, a.id) < (?, ?)"), args.push(Number(c[0]), c[1]));
  const rows = await many<Row>(
    db,
    `SELECT ${COLS} FROM accounts a JOIN characters c ON c.account_id = a.id WHERE ${where.join(" AND ")} ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
    ...args,
    limit + 1,
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await toRows(ctx, page, cap), next: rows.length > limit && last ? encodeCursor([last.created_at, last.id]) : null };
}

async function toRows(ctx: Ctx, rows: Row[], capCents: number): Promise<AdminCharacterRow[]> {
  const [owners, costs] = await Promise.all([
    accounts.usernames(ctx, rows.flatMap((r) => (r.owner_id ? [r.owner_id] : []))),
    analytics.characterCostsToday(ctx, rows.map((r) => r.id)),
  ]);
  return rows.map((r) => {
    const cost = costs.get(r.id) ?? 0;
    return {
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      owner: r.owner_id ? { id: r.owner_id, username: owners.get(r.owner_id) ?? null } : null,
      followers: r.followers,
      official: !!r.official,
      postsPerDay: (JSON.parse(r.autopost) as { postsPerDay?: number }).postsPerDay ?? 0,
      publishMode: r.publish_mode ?? "self",
      pausedAt: r.production_paused_at,
      status: r.status,
      costToday: cost,
      overBudget: capCents > 0 && cost > capCents,
      createdAt: r.created_at,
    };
  });
}

async function setColumn(ctx: Ctx, id: string, sql: string, ...args: unknown[]): Promise<void> {
  const r = await run(ctx.db.primary("core"), `UPDATE characters SET ${sql}, updated_at = ? WHERE account_id = ?`, ...args, ctx.now, id);
  if (!r.meta.changes) throw new AppError("not_found");
}

/** Paused Characters write no auto-posts and no proactive comments; they still answer chats. */
export async function setPaused(ctx: Ctx, id: string, paused: boolean): Promise<void> {
  await setColumn(ctx, id, "production_paused_at = ?", paused ? ctx.now : null);
}

export async function setOfficial(ctx: Ctx, id: string, official: boolean): Promise<void> {
  await setColumn(ctx, id, "official = ?", official ? 1 : 0);
}

/**
 * An official Character, owned by the staff member who creates it (they run it from the studio like any owner).
 * Reserved names are allowed; no slot limit; the persona still goes through the AI review.
 */
export async function createOfficial(ctx: Ctx, actorId: string, input: { username: string; displayName: string; bio: string; persona: string; greeting: string; nsfw: boolean }): Promise<string> {
  await accounts.assertUsernameFree(ctx, input.username, { allowReserved: true });
  const core = ctx.db.primary("core");
  const id = newId(ctx.now);
  await batch(core, [
    stmt(
      core,
      "INSERT INTO accounts (id, kind, username, display_name, bio, owner_id, publish_mode, status, created_at, updated_at) VALUES (?, 'character', ?, ?, ?, ?, 'self', 'active', ?, ?)",
      id, input.username, input.displayName, input.bio, actorId, ctx.now, ctx.now,
    ),
    stmt(core, "INSERT INTO characters (account_id, persona, greeting, nsfw, official, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)", id, input.persona, input.greeting, input.nsfw ? 1 : 0, ctx.now, ctx.now),
  ]);
  await ctx.jobs.dispatchMany([
    { type: "moderation.scan", subject: "character", id },
    { type: "search.index", postId: `account:${id}` },
  ]);
  return id;
}
