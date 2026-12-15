/**
 * Earnings holds and clawbacks.
 *
 * Every earnings credit is held for payout.hold_days (one earning_holds row per credit) before it can be withdrawn,
 * so a refund or a card dispute that arrives within that window can still take it back. points_balance.earnings is
 * the whole earnings balance; the held part is the holds not yet due, the rest is withdrawable. Nothing has to run
 * when a hold ends: it simply stops counting as held.
 *
 * A clawback takes earnings back from held earnings first (the holds released last first), then from withdrawable
 * earnings, and may leave the balance negative; payouts stay blocked until later earnings cover it.
 */
import type { EarningsView, HoldView } from "@app/contracts";
import { idFloor, newId } from "@app/core";
import { batch, many, one, stmt, type Db } from "@app/db";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";

const DAY = 86_400_000;

/**
 * The holding period for new earnings of an account. Stablecoin payouts cannot be reversed, so a payee (for a
 * Character, its owner) whose account is younger than payout.new_account_days or who has never been paid out yet gets
 * the longer payout.new_hold_days; established payees get payout.hold_days.
 */
export async function holdFor(ctx: Ctx, accountId: string): Promise<HoldView> {
  const [a, days, newDays, newAccountDays] = await Promise.all([
    one<{ id: string; created_at: number }>(
      ctx.db.get("core"),
      "SELECT COALESCE(o.id, a.id) AS id, COALESCE(o.created_at, a.created_at) AS created_at FROM accounts a LEFT JOIN accounts o ON o.id = a.owner_id WHERE a.id = ?",
      accountId,
    ),
    ctx.config.get<number>("payout.hold_days", CONFIG_DEFAULTS["payout.hold_days"]),
    ctx.config.get<number>("payout.new_hold_days", CONFIG_DEFAULTS["payout.new_hold_days"]),
    ctx.config.get<number>("payout.new_account_days", CONFIG_DEFAULTS["payout.new_account_days"]),
  ]);
  if (!a || a.created_at > ctx.now - newAccountDays * DAY) return { days: newDays, reason: "new_account" };
  const paid = await one(ctx.db.get("commerce"), "SELECT 1 AS x FROM payouts INDEXED BY payouts_requester WHERE requested_by = ? AND status = 'sent' LIMIT 1", a.id);
  return paid ? { days, reason: "established" } : { days: newDays, reason: "first_payout" };
}

/** Held earnings of account ?1 at time ?2 */
export const HELD_SQL = "(SELECT COALESCE(SUM(remaining), 0) FROM earning_holds WHERE account_id = ?1 AND available_at > ?2 AND remaining > 0)";

export async function earningsOf(ctx: Ctx, accountId: string, db: Db = ctx.db.get("commerce")): Promise<EarningsView> {
  const [b, h] = await Promise.all([
    one<{ earnings: number }>(db, "SELECT earnings FROM points_balance WHERE account_id = ?", accountId),
    one<{ held: number | null; next: number | null; nextPoints: number | null }>(
      db,
      `SELECT SUM(remaining) AS held, MIN(available_at) AS next,
         SUM(CASE WHEN available_at = (SELECT MIN(available_at) FROM earning_holds WHERE account_id = ?1 AND available_at > ?2 AND remaining > 0) THEN remaining ELSE 0 END) AS nextPoints
       FROM earning_holds WHERE account_id = ?1 AND available_at > ?2 AND remaining > 0`,
      accountId,
      ctx.now,
    ),
  ]);
  const pending = h?.held ?? 0;
  return { available: (b?.earnings ?? 0) - pending, pending, nextRelease: h?.next ? { points: h.nextPoints ?? 0, at: h.next } : null };
}

/** Holds an earnings credit until availableAt; runs in the credit's batch, only if its ledger row was written. */
export function holdStatement(db: Db, h: { ledgerId: string; accountId: string; points: number; availableAt: number; now: number }): D1PreparedStatement {
  return stmt(
    db,
    "INSERT INTO earning_holds (id, account_id, points, remaining, available_at, created_at) SELECT ?1, ?2, ?3, ?3, ?4, ?5 WHERE ?3 > 0 AND EXISTS (SELECT 1 FROM points_ledger WHERE id = ?1)",
    h.ledgerId, h.accountId, h.points, h.availableAt, h.now,
  );
}

export interface Claw {
  payeeId: string;
  points: number;
  idemKey: string;
  ref: { type: string; id: string };
  source: "refund" | "dispute" | "takedown";
  orderId: string | null;
  /** The payer's debit the points came from, and how much of it this recovers */
  debitId: string | null;
  gross: number;
  /** Only if this ledger row exists (a statement earlier in the same batch wrote it) */
  after?: string;
}

/**
 * The statements of one clawback, for a batch. A replay (same idemKey) writes nothing: the ledger insert is ignored
 * and everything after it depends on the fresh ledger id.
 */
export function clawStatements(db: Db, now: number, c: Claw): D1PreparedStatement[] {
  const id = newId(now);
  const exists = "EXISTS (SELECT 1 FROM points_ledger WHERE id = ?)";
  return [
    stmt(
      db,
      `INSERT OR IGNORE INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at)
       SELECT ?, ?, ?, 'earnings', 'clawback', ?, ?, ?, ? WHERE ? > 0 ${c.after ? `AND ${exists}` : ""}`,
      id, c.payeeId, -c.points, c.ref.type, c.ref.id, c.idemKey, now, c.points, ...(c.after ? [c.after] : []),
    ),
    stmt(
      db,
      `INSERT INTO clawbacks (id, payee_id, points, from_pending, source, order_id, debit_id, gross, created_at)
       SELECT ?3, ?1, ?4, MIN(?4, ${HELD_SQL}), ?5, ?6, ?7, ?8, ?2 WHERE ${exists.replace("?", "?3")}`,
      c.payeeId, now, id, c.points, c.source, c.orderId, c.debitId, c.gross,
    ),
    stmt(
      db,
      `WITH h AS (SELECT id, SUM(remaining) OVER (ORDER BY available_at DESC, id DESC) - remaining AS before
                  FROM earning_holds WHERE account_id = ?1 AND available_at > ?2 AND remaining > 0)
       UPDATE earning_holds SET remaining = remaining - MIN(remaining, ?3 - h.before) FROM h
       WHERE earning_holds.id = h.id AND h.before < ?3 AND ${exists.replace("?", "?4")}`,
      c.payeeId, now, c.points, id,
    ),
    stmt(
      db,
      `INSERT INTO points_balance (account_id, earnings, updated_at) SELECT ?, ?, ? WHERE ${exists}
       ON CONFLICT(account_id) DO UPDATE SET earnings = earnings + excluded.earnings, updated_at = excluded.updated_at`,
      c.payeeId, -c.points, now, id,
    ),
  ];
}

/** Earnings already taken back for one payer debit, in total and by one order */
async function recovered(db: Db, debitId: string, orderId: string): Promise<{ gross: number; net: number; byOrder: number | null }> {
  const rows = await many<{ order_id: string | null; gross: number; points: number }>(db, "SELECT order_id, gross, points FROM clawbacks INDEXED BY clawbacks_debit WHERE debit_id = ?", debitId);
  const mine = rows.find((r) => r.order_id === orderId);
  return { gross: rows.reduce((n, r) => n + r.gross, 0), net: rows.reduce((n, r) => n + r.points, 0), byOrder: mine ? mine.gross : null };
}

/**
 * After a refund or a dispute of an order, points the order bought that the payer had already spent: follow the
 * payer's tips, paid messages and unlocks since the order was paid, newest first, and take the payee's share of each
 * back until `shortfall` points are covered. Points spent on the platform itself (boosts, generation, slots) are not
 * recovered from anyone. Each payee hit is notified once per order. Safe to rerun: a debit this order already
 * recovered from counts toward the shortfall again without a second clawback.
 */
export async function recoverSpent(ctx: Ctx, order: { id: string; account_id: string; paid_at: number | null }, shortfall: number, source: "refund" | "dispute"): Promise<number> {
  const db = ctx.db.primary("commerce");
  let left = shortfall;
  let before: string | null = null;
  const payees = new Set<string>();
  while (left > 0) {
    const debits: Array<{ id: string; delta: number; idem_key: string }> = await many(
      db,
      `SELECT id, delta, idem_key FROM points_ledger INDEXED BY points_ledger_account
       WHERE account_id = ? AND id >= ? ${before ? "AND id < ?" : ""} AND reason IN ('tip_sent', 'message_sent', 'unlock_paid') AND idem_key LIKE '%:pay'
       ORDER BY id DESC LIMIT 100`,
      ...(before ? [order.account_id, idFloor(order.paid_at ?? 0), before] : [order.account_id, idFloor(order.paid_at ?? 0)]),
    );
    for (const d of debits) {
      if (left <= 0) break;
      const gross = -d.delta;
      const [earn, done] = await Promise.all([
        one<{ account_id: string; delta: number }>(db, "SELECT account_id, delta FROM points_ledger WHERE idem_key = ?", `${d.idem_key.slice(0, -4)}:earn`),
        recovered(db, d.id, order.id),
      ]);
      if (done.byOrder !== null) {
        left -= done.byOrder;
        continue;
      }
      const open = gross - done.gross;
      const take = Math.min(left, open);
      if (take <= 0 || !earn) continue;
      left -= take;
      // The payee's share of what is taken; the last part of a debit takes exactly what is left of the share
      const net = take === open ? earn.delta - done.net : Math.floor((take * earn.delta) / gross);
      if (net <= 0) continue;
      await batch(
        db,
        clawStatements(db, ctx.now, {
          payeeId: earn.account_id,
          points: net,
          idemKey: `claw:${order.id}:${d.id}`,
          ref: { type: "order", id: order.id },
          source,
          orderId: order.id,
          debitId: d.id,
          gross: take,
        }),
      );
      payees.add(earn.account_id);
    }
    if (debits.length < 100) break;
    before = debits[debits.length - 1]!.id;
  }
  for (const accountId of payees) await ctx.jobs.dispatch({ type: "notify", accountId, kind: "earnings_clawback", actorId: "", subjectId: order.id });
  return shortfall - Math.max(0, left);
}

/** For a takedown refund of an unlock: what earlier refunds and disputes already took back from its debit */
export async function recoveredFromDebit(db: Db, debitId: string): Promise<{ gross: number; net: number }> {
  const r = await recovered(db, debitId, "");
  return { gross: r.gross, net: r.net };
}

/**
 * Gives back what a dispute of the order clawed back, after we won it. The points return as withdrawable earnings:
 * the payment is final now, so the held part is not held again. The clawback row goes (so the payer debit can be
 * recovered again by a later refund) and its ledger entry's idempotency key is renamed for the same reason.
 */
export async function restoreClawbacks(ctx: Ctx, orderId: string): Promise<void> {
  const db = ctx.db.primary("commerce");
  const rows = await many<{ id: string; payee_id: string; points: number }>(db, "SELECT id, payee_id, points FROM clawbacks WHERE order_id = ? AND source = 'dispute'", orderId);
  for (const r of rows) {
    await batch(db, [
      stmt(
        db,
        `INSERT OR IGNORE INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at)
         SELECT ?, ?, ?, 'earnings', 'clawback', 'order', ?, ?, ? WHERE ? > 0`,
        newId(ctx.now), r.payee_id, r.points, orderId, `unclaw:${r.id}`, ctx.now, r.points,
      ),
      stmt(db, "UPDATE points_balance SET earnings = earnings + ?, updated_at = ? WHERE account_id = ? AND changes() = 1", r.points, ctx.now, r.payee_id),
      stmt(db, "UPDATE points_ledger SET idem_key = idem_key || ':undone' WHERE id = ?", r.id),
      stmt(db, "DELETE FROM clawbacks WHERE id = ?", r.id),
    ]);
  }
  for (const accountId of new Set(rows.filter((r) => r.points > 0).map((r) => r.payee_id))) {
    await ctx.jobs.dispatch({ type: "notify", accountId, kind: "earnings_restored", actorId: "", subjectId: orderId });
  }
}
