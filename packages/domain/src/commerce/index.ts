/**
 * Points ledger. Every debit is a conditional update plus ledger rows in one batch (a D1 batch is a transaction):
 * with insufficient balance the update touches 0 rows and the chained inserts are skipped; idempotency keys prevent double charges.
 */
import type { PointsBalance } from "@app/contracts";
import { AppError, newId } from "@app/core";
import { batch, many, one, placeholders, run, stmt, type Db } from "@app/db";
import type { Ctx } from "../context.ts";
import { cutOf, cutPct, type CutCategory } from "./cuts.ts";
import { earningsOf, holdFor, holdStatement } from "./earnings.ts";

export type Reason =
  | "topup" | "subscription_grant" | "grant_expired" | "tip_sent" | "tip_received" | "message_sent" | "message_received"
  | "unlock_paid" | "unlock_earned" | "boost" | "character_slot" | "generation" | "invite_reward" | "payout" | "refund" | "clawback" | "admin_adjust" | "platform_fee" | "heat_pool";

export async function balance(ctx: Ctx, accountId: string): Promise<PointsBalance> {
  const db = ctx.db.get("commerce");
  const [b, g, e] = await Promise.all([
    one<{ balance: number }>(db, "SELECT balance FROM points_balance WHERE account_id = ?", accountId),
    one<{ granted: number | null; next: number | null; expiring: number | null }>(
      db,
      `SELECT SUM(remaining) AS granted, MIN(expires_at) AS next,
         SUM(CASE WHEN expires_at = (SELECT MIN(expires_at) FROM point_grants WHERE account_id = ?1 AND remaining > 0) THEN remaining ELSE 0 END) AS expiring
       FROM point_grants WHERE account_id = ?1 AND remaining > 0`,
      accountId,
    ),
    earningsOf(ctx, accountId, db),
  ]);
  return {
    balance: b?.balance ?? 0,
    earnings: e.available,
    pending: e.pending,
    nextRelease: e.nextRelease,
    granted: g?.granted ?? 0,
    nextExpiry: g?.next ? { points: g.expiring ?? 0, at: g.next } : null,
  };
}

/**
 * Takes a debit out of the account's grants, earliest expiry first, so granted points are spent before bought ones.
 * Runs last in the debit's batch and only if this batch wrote the debit's ledger row: ledgerId is fresh per call,
 * unlike the idempotency key, so a replayed request whose debit was skipped consumes nothing. Grants past their
 * expiry but not yet swept by the cron count too: they are still inside balance, and skipping them would let the
 * sweep take bought points instead.
 */
function consumeGrants(db: Db, accountId: string, points: number, ledgerId: string): D1PreparedStatement {
  return stmt(
    db,
    `WITH g AS (SELECT id, SUM(remaining) OVER (ORDER BY expires_at, id) - remaining AS before FROM point_grants WHERE account_id = ?1 AND remaining > 0)
     UPDATE point_grants SET remaining = remaining - MIN(remaining, ?2 - g.before) FROM g
     WHERE point_grants.id = g.id AND g.before < ?2 AND EXISTS (SELECT 1 FROM points_ledger WHERE id = ?3)`,
    accountId, points, ledgerId,
  );
}

export async function credit(ctx: Ctx, accountId: string, points: number, reason: Reason, ref: { type: string; id: string }, idemKey: string, bucket: "balance" | "earnings" = "balance"): Promise<void> {
  const db = ctx.db.get("commerce");
  await batch(db, [
    stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", newId(ctx.now), accountId, points, bucket, reason, ref.type, ref.id, idemKey, ctx.now),
    stmt(
      db,
      `INSERT INTO points_balance (account_id, ${bucket}, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET ${bucket} = ${bucket} + excluded.${bucket}, updated_at = excluded.updated_at`,
      accountId,
      points,
      ctx.now,
    ),
  ]).catch((e: unknown) => {
    if (String(e).includes("UNIQUE") && String(e).includes("idem_key")) return; // retried request: already recorded
    throw e;
  });
}

/**
 * The statements of an earnings credit from the platform (no payer), held like a transfer's credit (holdFor), for a
 * caller's batch. A replay (same idemKey) writes nothing: the ledger insert is ignored and the rest depends on its id.
 */
export function earnStatements(db: Db, now: number, e: { accountId: string; points: number; reason: Reason; ref: { type: string; id: string }; idemKey: string; holdDays: number }): { ledgerId: string; statements: D1PreparedStatement[] } {
  const id = newId(now);
  return {
    ledgerId: id,
    statements: [
      stmt(db, "INSERT OR IGNORE INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) VALUES (?, ?, ?, 'earnings', ?, ?, ?, ?, ?)", id, e.accountId, e.points, e.reason, e.ref.type, e.ref.id, e.idemKey, now),
      stmt(
        db,
        `INSERT INTO points_balance (account_id, earnings, updated_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM points_ledger WHERE id = ?)
         ON CONFLICT(account_id) DO UPDATE SET earnings = earnings + excluded.earnings, updated_at = excluded.updated_at`,
        e.accountId, e.points, now, id,
      ),
      holdStatement(db, { ledgerId: id, accountId: e.accountId, points: e.points, availableAt: now + e.holdDays * 86_400_000, now }),
    ],
  };
}

/** Which cut applies to an earning */
const CUT_OF_REASON: Partial<Record<Reason, CutCategory>> = { tip_received: "tip", message_received: "message", unlock_earned: "drama" };

/**
 * Debit the payer and credit the payee's earnings minus the platform cut (cuts.ts), in one transaction. The credit is
 * held for the payee's holding period (holdFor in earnings.ts). Earnings accrue even outside the creator program but can only be
 * withdrawn after joining. `keep`: the platform keeps the whole price (a Character's photo whose owner is not in the
 * creator program); the payer's side is the same.
 */
export async function transfer(
  ctx: Ctx,
  input: { payerId: string; payeeId: string; points: number; paidReason: Reason; earnedReason: Reason; ref: { type: string; id: string }; idemKey: string; keep?: boolean },
): Promise<{ fee: number; net: number; replayed: boolean }> {
  if (input.points <= 0) throw new AppError("bad_request");
  const category = CUT_OF_REASON[input.earnedReason];
  if (!category) throw new AppError("bad_request");
  const [pct, hold] = await Promise.all([input.keep ? 100 : cutPct(ctx, input.payeeId, category), holdFor(ctx, input.payeeId)]);
  const fee = cutOf(input.points, pct);
  const net = input.points - fee;
  const db = ctx.db.primary("commerce");
  const debitId = newId(ctx.now);
  const earnId = newId(ctx.now + 1);
  // Replay of a request that already succeeded (checked first: by then the debit may no longer fit)
  if (await one(db, "SELECT 1 FROM points_ledger WHERE idem_key = ?", `${input.idemKey}:pay`)) return { fee, net, replayed: true };
  // Each statement only runs if the previous one changed a row (changes() = 1)
  const earned = net > 0
    ? [
        stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'earnings', ?, ?, ?, ?, ? WHERE changes() = 1", earnId, input.payeeId, net, input.earnedReason, input.ref.type, input.ref.id, `${input.idemKey}:earn`, ctx.now),
        stmt(
          db,
          `INSERT INTO points_balance (account_id, earnings, updated_at) SELECT ?, ?, ? WHERE changes() = 1
           ON CONFLICT(account_id) DO UPDATE SET earnings = earnings + excluded.earnings, updated_at = excluded.updated_at`,
          input.payeeId,
          net,
          ctx.now,
        ),
        holdStatement(db, { ledgerId: earnId, accountId: input.payeeId, points: net, availableAt: ctx.now + hold.days * 86_400_000, now: ctx.now }),
      ]
    : [];
  try {
    const results = await batch(db, [
      stmt(db, "UPDATE points_balance SET balance = balance - ?, updated_at = ? WHERE account_id = ? AND balance >= ?", input.points, ctx.now, input.payerId, input.points),
      stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'balance', ?, ?, ?, ?, ? WHERE changes() = 1", debitId, input.payerId, -input.points, input.paidReason, input.ref.type, input.ref.id, `${input.idemKey}:pay`, ctx.now),
      ...earned,
      consumeGrants(db, input.payerId, input.points, debitId),
    ]);
    if (!results[0]?.meta.changes) throw new AppError("payment_required", "insufficient points");
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (String(e).includes("idem_key")) return { fee, net, replayed: true }; // idempotent replay
    throw e;
  }
  return { fee, net, replayed: false };
}

/**
 * Several debits of one account in one transaction, all or none: a generation fee to the platform and a price paid
 * ahead for a payee (`${idemKey}:pay`, earned later through earnPaid or given back). Parts of 0 points are skipped.
 */
export async function spendParts(ctx: Ctx, accountId: string, parts: Array<{ points: number; reason: Reason; ref: { type: string; id: string }; idemKey: string }>): Promise<void> {
  const items = parts.filter((p) => p.points > 0);
  if (!items.length) return;
  const total = items.reduce((n, p) => n + p.points, 0);
  const db = ctx.db.primary("commerce");
  const ids = items.map((_, i) => newId(ctx.now + i));
  const [upd] = await batch(db, [
    stmt(db, "UPDATE points_balance SET balance = balance - ?, updated_at = ? WHERE account_id = ? AND balance >= ?", total, ctx.now, accountId, total),
    ...items.map((p, i) =>
      stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'balance', ?, ?, ?, ?, ? WHERE changes() = 1", ids[i], accountId, -p.points, p.reason, p.ref.type, p.ref.id, p.idemKey, ctx.now),
    ),
    consumeGrants(db, accountId, total, ids[0]!),
  ]);
  if (!upd?.meta.changes) throw new AppError("payment_required", "insufficient points", { price: total });
}

/**
 * The payee's side of a price paid ahead as `${idemKey}:pay` (spendParts): earnings minus the cut, held like a
 * transfer's credit, as `${idemKey}:earn` so refunds and disputes of the payer claw it back. A replay writes nothing.
 */
export async function earnPaid(ctx: Ctx, input: { payeeId: string; points: number; earnedReason: Reason; ref: { type: string; id: string }; idemKey: string }): Promise<{ fee: number; net: number }> {
  const category = CUT_OF_REASON[input.earnedReason];
  if (!category || input.points <= 0) throw new AppError("bad_request");
  const [pct, hold] = await Promise.all([cutPct(ctx, input.payeeId, category), holdFor(ctx, input.payeeId)]);
  const fee = cutOf(input.points, pct);
  const net = input.points - fee;
  if (net > 0) {
    const db = ctx.db.primary("commerce");
    await batch(db, earnStatements(db, ctx.now, { accountId: input.payeeId, points: net, reason: input.earnedReason, ref: input.ref, idemKey: `${input.idemKey}:earn`, holdDays: hold.days }).statements);
  }
  return { fee, net };
}

/**
 * `then` adds statements to the debit's transaction; they must check that the debit happened, e.g. with
 * `WHERE EXISTS (SELECT 1 FROM points_ledger WHERE id = <ledgerId>)`.
 */
export async function spend(
  ctx: Ctx,
  accountId: string,
  points: number,
  reason: Reason,
  ref: { type: string; id: string },
  idemKey: string,
  then?: (db: Db, ledgerId: string) => D1PreparedStatement[],
): Promise<void> {
  const db = ctx.db.primary("commerce");
  const debitId = newId(ctx.now);
  const [upd] = await batch(db, [
    stmt(db, "UPDATE points_balance SET balance = balance - ?, updated_at = ? WHERE account_id = ? AND balance >= ?", points, ctx.now, accountId, points),
    stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'balance', ?, ?, ?, ?, ? WHERE changes() = 1", debitId, accountId, -points, reason, ref.type, ref.id, idemKey, ctx.now),
    consumeGrants(db, accountId, points, debitId),
    ...(then?.(db, debitId) ?? []),
  ]);
  if (!upd?.meta.changes) throw new AppError("payment_required", "insufficient points");
}

/** A replayed request returns the first tip's id without recording or announcing the tip again. */
export async function tip(ctx: Ctx, fromId: string, toId: string, points: number, subject: { type: string; id: string } | null, note: string | null, idemKey: string): Promise<string> {
  if (fromId === toId) throw new AppError("bad_request");
  const id = newId(ctx.now);
  const { replayed } = await transfer(ctx, { payerId: fromId, payeeId: toId, points, paidReason: "tip_sent", earnedReason: "tip_received", ref: { type: "tip", id }, idemKey });
  if (replayed) return (await one<{ ref_id: string }>(ctx.db.primary("commerce"), "SELECT ref_id FROM points_ledger WHERE idem_key = ?", `${idemKey}:pay`))?.ref_id ?? id;
  await run(ctx.db.get("commerce"), "INSERT INTO tips (id, from_id, to_id, points, subject, subject_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, fromId, toId, points, subject?.type ?? null, subject?.id ?? null, note, ctx.now);
  await ctx.jobs.dispatch({ type: "notify", accountId: toId, kind: "tip", actorId: fromId, subjectId: id });
  return id;
}

/** A tip the account received: who sent it and what it was for (subject null = the account itself). */
export async function receivedTip(ctx: Ctx, accountId: string, tipId: string): Promise<{ fromId: string; subject: { type: string; id: string } | null }> {
  const t = await one<{ from_id: string; subject: string | null; subject_id: string | null }>(ctx.db.get("commerce"), "SELECT from_id, subject, subject_id FROM tips WHERE id = ? AND to_id = ?", tipId, accountId);
  if (!t) throw new AppError("not_found");
  return { fromId: t.from_id, subject: t.subject && t.subject_id ? { type: t.subject, id: t.subject_id } : null };
}

/** Which of `toIds` the account has ever tipped (tips are never refunded, so one tip counts for good) */
export async function tippedAmong(ctx: Ctx, fromId: string, toIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(toIds)].filter((id) => id !== fromId);
  if (!ids.length) return new Set();
  const rows = await many<{ to_id: string }>(
    ctx.db.get("commerce"),
    `SELECT DISTINCT to_id FROM tips INDEXED BY tips_pair WHERE from_id = ? AND to_id IN (${placeholders(ids.length)})`,
    fromId,
    ...ids,
  );
  return new Set(rows.map((r) => r.to_id));
}

export * from "./cuts.ts";
export * from "./earnings.ts";
export * from "./orders.ts";
export { applyInvoice, applySubscription, billingPortal, changePlan, membershipOf, sandboxFirstInvoice, setCancelAtEnd, simulateRenewal, stopMembership, RENEWAL_GRACE_MS } from "./memberships.ts";
export * from "./unlocks.ts";
export * from "./payouts.ts";
export * from "./admin.ts";
export * from "./ledger.ts";
