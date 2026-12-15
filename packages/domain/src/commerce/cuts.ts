/**
 * Platform cuts. Precedence: a per-account override (cut_overrides, set in admin), then the gold check rate for gold
 * accounts, then the category default. The payout fee is a cut too: its default is payout.fee_pct and only overrides
 * change it.
 */
import type { CutCategory, CutOverrideView } from "@app/contracts";
import { decodeCursor, encodeCursor } from "@app/core";
import { many, one, run } from "@app/db";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";

export type { CutCategory };

export async function cutPct(ctx: Ctx, accountId: string, category: CutCategory): Promise<number> {
  const o = await one<{ pct: number }>(ctx.db.primary("commerce"), "SELECT pct FROM cut_overrides WHERE account_id = ? AND category = ? AND (expires_at IS NULL OR expires_at > ?)", accountId, category, ctx.now);
  if (o) return o.pct;
  if (category === "payout") return ctx.config.get<number>("payout.fee_pct", CONFIG_DEFAULTS["payout.fee_pct"]);
  const a = await one<{ verified: string | null }>(ctx.db.get("core"), "SELECT verified FROM accounts WHERE id = ?", accountId);
  const table = a?.verified === "gold" ? "commerce.gold_cuts" : "commerce.cuts";
  const cuts = await ctx.config.get<Record<string, number>>(table, CONFIG_DEFAULTS[table]);
  return cuts[category] ?? CONFIG_DEFAULTS[table][category] ?? 0;
}

/** The platform's share of `points`, rounded down so the creator never gets less than their percentage. */
export function cutOf(points: number, pct: number): number {
  return Math.floor((points * pct) / 100);
}

export async function setCutOverride(ctx: Ctx, adminId: string, accountId: string, category: CutCategory, pct: number | null, note: string | null, expiresAt: number | null = null): Promise<void> {
  const db = ctx.db.primary("commerce");
  if (pct === null) {
    await run(db, "DELETE FROM cut_overrides WHERE account_id = ? AND category = ?", accountId, category);
    return;
  }
  await run(
    db,
    `INSERT INTO cut_overrides (account_id, category, pct, note, updated_by, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id, category) DO UPDATE SET pct = excluded.pct, note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at, expires_at = excluded.expires_at`,
    accountId, category, pct, note, adminId, ctx.now, expiresAt,
  );
}

/** Admin list, latest change first (expired ones included, marked by expiresAt); one account's live overrides when accountId is given. */
export async function cutOverrides(ctx: Ctx, accountId: string | null, cursor: string | undefined, limit: number): Promise<{ items: CutOverrideView[]; next: string | null }> {
  const c = decodeCursor(cursor);
  type Row = { account_id: string; category: CutCategory; pct: number; note: string | null; updated_by: string; updated_at: number; expires_at: number | null };
  const rows = accountId
    ? await many<Row>(ctx.db.get("commerce"), "SELECT account_id, category, pct, note, updated_by, updated_at, expires_at FROM cut_overrides WHERE account_id = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY category", accountId, ctx.now)
    : await many<Row>(
        ctx.db.get("commerce"),
        `SELECT account_id, category, pct, note, updated_by, updated_at, expires_at FROM cut_overrides INDEXED BY cut_overrides_time
         ${c ? "WHERE (updated_at, account_id, category) < (?, ?, ?)" : ""} ORDER BY updated_at DESC, account_id DESC, category DESC LIMIT ?`,
        ...(c ? [Number(c[0]), c[1], c[2], limit + 1] : [limit + 1]),
      );
  const page = accountId ? rows : rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({ accountId: r.account_id, category: r.category, pct: r.pct, note: r.note, updatedBy: r.updated_by, updatedAt: r.updated_at, expiresAt: r.expires_at })),
    next: !accountId && rows.length > limit && last ? encodeCursor([String(last.updated_at), last.account_id, last.category]) : null,
  };
}
