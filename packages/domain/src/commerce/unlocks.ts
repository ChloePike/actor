/** Drama unlocks: purchases of an episode (or the whole series, episode 0) and their refunds after a takedown. */
import { newId } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import type { Ctx } from "../context.ts";
import { transfer } from "./index.ts";

/** Matches a whole-series unlock too. Refunded unlocks grant nothing. */
export async function hasUnlocked(ctx: Ctx, accountId: string, seriesId: string, episodeIdx: number): Promise<boolean> {
  const r = await one(ctx.db.get("commerce"), "SELECT 1 FROM unlocks WHERE account_id = ? AND series_id = ? AND episode_idx IN (0, ?) AND refunded_at IS NULL", accountId, seriesId, episodeIdx);
  return !!r;
}

/**
 * Pay for an unlock and record it. A purchase made after an earlier one was refunded needs its own idempotency key,
 * otherwise the transfer would be taken for a replay of the refunded purchase and nothing would be charged.
 */
export async function buyUnlock(ctx: Ctx, input: { accountId: string; payeeId: string; seriesId: string; episodeIdx: number; points: number }): Promise<void> {
  const db = ctx.db.primary("commerce");
  const prev = await one<{ refunded_at: number | null }>(db, "SELECT refunded_at FROM unlocks WHERE account_id = ? AND series_id = ? AND episode_idx = ?", input.accountId, input.seriesId, input.episodeIdx);
  if (prev && prev.refunded_at === null) return;
  const base = `unlock:${input.accountId}:${input.seriesId}:${input.episodeIdx}`;
  const { net } = await transfer(ctx, {
    payerId: input.accountId,
    payeeId: input.payeeId,
    points: input.points,
    paidReason: "unlock_paid",
    earnedReason: "unlock_earned",
    ref: { type: "series", id: input.seriesId },
    idemKey: prev ? `${base}:${prev.refunded_at}` : base,
  });
  await run(
    db,
    `INSERT INTO unlocks (account_id, series_id, episode_idx, points, earned, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id, series_id, episode_idx) DO UPDATE SET points = excluded.points, earned = excluded.earned, created_at = excluded.created_at, refunded_at = NULL
     WHERE unlocks.refunded_at IS NOT NULL`,
    input.accountId,
    input.seriesId,
    input.episodeIdx,
    input.points,
    net,
    ctx.now,
  );
}

export interface OpenUnlock { account_id: string; episode_idx: number; points: number; earned: number; created_at: number }

/** Unrefunded unlocks of a series (episodeIdx null) or of one episode, oldest payer first. */
export async function openUnlocks(ctx: Ctx, seriesId: string, episodeIdx: number | null, limit: number): Promise<OpenUnlock[]> {
  return many<OpenUnlock>(
    ctx.db.primary("commerce"),
    `SELECT account_id, episode_idx, points, earned, created_at FROM unlocks INDEXED BY unlocks_series
      WHERE series_id = ? ${episodeIdx === null ? "" : "AND episode_idx = ?"} AND refunded_at IS NULL LIMIT ?`,
    ...(episodeIdx === null ? [seriesId, limit] : [seriesId, episodeIdx, limit]),
  );
}

/**
 * Return an unlock's points to its payer and take the creator's share back from their earnings, in one transaction.
 * Marking the unlock refunded comes first and every later statement depends on it, so a replay changes nothing.
 * Earnings already withdrawn cannot be clawed back (earnings never go negative): the platform covers that part.
 */
export async function refundUnlock(ctx: Ctx, seriesId: string, payeeId: string, u: OpenUnlock): Promise<void> {
  const db = ctx.db.primary("commerce");
  const key = `refund:unlock:${u.account_id}:${seriesId}:${u.episode_idx}:${u.created_at}`;
  const creditId = newId(ctx.now);
  const clawId = newId(ctx.now + 1);
  await batch(db, [
    stmt(db, "UPDATE unlocks SET refunded_at = ? WHERE account_id = ? AND series_id = ? AND episode_idx = ? AND created_at = ? AND refunded_at IS NULL", ctx.now, u.account_id, seriesId, u.episode_idx, u.created_at),
    stmt(
      db,
      "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'balance', 'refund', 'series', ?, ?, ? WHERE changes() = 1",
      creditId, u.account_id, u.points, seriesId, key, ctx.now,
    ),
    stmt(
      db,
      `INSERT INTO points_balance (account_id, balance, updated_at) SELECT ?, ?, ? WHERE changes() = 1
       ON CONFLICT(account_id) DO UPDATE SET balance = balance + excluded.balance, updated_at = excluded.updated_at`,
      u.account_id, u.points, ctx.now,
    ),
    stmt(
      db,
      `INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at)
       SELECT ?, account_id, -MIN(?, earnings), 'earnings', 'refund', 'series', ?, ?, ? FROM points_balance
        WHERE account_id = ? AND earnings > 0 AND ? > 0 AND EXISTS (SELECT 1 FROM points_ledger WHERE id = ?)`,
      clawId, u.earned, seriesId, `${key}:claw`, ctx.now, payeeId, u.earned, creditId,
    ),
    stmt(db, "UPDATE points_balance SET earnings = earnings - MIN(?, earnings), updated_at = ? WHERE account_id = ? AND EXISTS (SELECT 1 FROM points_ledger WHERE id = ?)", u.earned, ctx.now, payeeId, clawId),
  ]);
}

/** Open unlocks of a series per episode number (0 = whole series), for the studio episode list. */
export async function unlockCounts(ctx: Ctx, seriesId: string): Promise<Map<number, number>> {
  const rows = await many<{ episode_idx: number; n: number }>(
    ctx.db.get("commerce"),
    "SELECT episode_idx, COUNT(*) AS n FROM unlocks INDEXED BY unlocks_series WHERE series_id = ? AND refunded_at IS NULL GROUP BY episode_idx",
    seriesId,
  );
  return new Map(rows.map((r) => [r.episode_idx, r.n]));
}
