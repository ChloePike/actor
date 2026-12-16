/** Drama unlocks: purchases of an episode (or the whole series, episode 0) and their refunds after a takedown. */
import { idFloor, newId } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import type { Ctx } from "../context.ts";
import { clawStatements, recoveredFromDebit } from "./earnings.ts";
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
 * The share is a clawback (earnings.ts): held earnings first, then withdrawable ones, and the balance may go negative.
 * Whatever an earlier refund or dispute of the payer's order already recovered from this purchase is left out, on
 * both sides.
 */
export async function refundUnlock(ctx: Ctx, seriesId: string, payeeId: string, u: OpenUnlock): Promise<void> {
  const db = ctx.db.primary("commerce");
  const key = `refund:unlock:${u.account_id}:${seriesId}:${u.episode_idx}:${u.created_at}`;
  const base = `unlock:${u.account_id}:${seriesId}:${u.episode_idx}`;
  const debit = await one<{ id: string }>(
    db,
    `SELECT id FROM points_ledger INDEXED BY points_ledger_account WHERE account_id = ? AND id >= ? AND id < ? AND reason = 'unlock_paid' AND (idem_key = ? OR idem_key LIKE ?)`,
    u.account_id, idFloor(u.created_at), idFloor(u.created_at + 1), `${base}:pay`, `${base}:%:pay`,
  );
  const done = debit ? await recoveredFromDebit(db, debit.id) : { gross: 0, net: 0 };
  const back = Math.max(0, u.points - done.gross);
  const creditId = newId(ctx.now);
  await batch(db, [
    stmt(db, "UPDATE unlocks SET refunded_at = ? WHERE account_id = ? AND series_id = ? AND episode_idx = ? AND created_at = ? AND refunded_at IS NULL", ctx.now, u.account_id, seriesId, u.episode_idx, u.created_at),
    stmt(
      db,
      "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'balance', 'refund', 'series', ?, ?, ? WHERE changes() = 1",
      creditId, u.account_id, back, seriesId, key, ctx.now,
    ),
    stmt(
      db,
      `INSERT INTO points_balance (account_id, balance, updated_at) SELECT ?, ?, ? WHERE changes() = 1
       ON CONFLICT(account_id) DO UPDATE SET balance = balance + excluded.balance, updated_at = excluded.updated_at`,
      u.account_id, back, ctx.now,
    ),
    ...clawStatements(db, ctx.now, {
      payeeId,
      points: Math.max(0, u.earned - done.net),
      idemKey: `${key}:claw`,
      ref: { type: "series", id: seriesId },
      source: "takedown",
      orderId: null,
      debitId: debit?.id ?? null,
      gross: back,
      after: creditId,
    }),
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

/**
 * Net points the payee earned per series since `since`: unlock earnings minus clawbacks of refunded ones (both are
 * ledger rows in the earnings bucket with the series as ref).
 */
export async function seriesEarnings(ctx: Ctx, payeeId: string, seriesIds: string[], since: number): Promise<Map<string, number>> {
  if (!seriesIds.length) return new Map();
  const rows = await many<{ ref_id: string; points: number }>(
    ctx.db.get("commerce"),
    `SELECT ref_id, SUM(delta) AS points FROM points_ledger INDEXED BY points_ledger_ref
      WHERE ref_type = 'series' AND ref_id IN (SELECT value FROM json_each(?)) AND created_at >= ? AND account_id = ? AND bucket = 'earnings' GROUP BY ref_id`,
    JSON.stringify(seriesIds),
    since,
    payeeId,
  );
  return new Map(rows.map((r) => [r.ref_id, r.points]));
}
