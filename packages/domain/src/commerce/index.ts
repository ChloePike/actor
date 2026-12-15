/**
 * Points ledger. Every debit is a conditional update plus ledger rows in one batch (a D1 batch is a transaction):
 * with insufficient balance the update touches 0 rows and the chained inserts are skipped; idempotency keys prevent double charges.
 */
import { AppError, newId } from "@app/core";
import { batch, one, run, stmt } from "@app/db";
import type { Ctx } from "../context.ts";

type Reason =
  | "topup" | "subscription_grant" | "tip_sent" | "tip_received" | "message_sent" | "message_received"
  | "unlock_paid" | "unlock_earned" | "boost" | "character_slot" | "invite_reward" | "payout" | "refund" | "admin_adjust" | "platform_fee";

export async function balance(ctx: Ctx, accountId: string): Promise<{ balance: number; earnings: number }> {
  const r = await one<{ balance: number; earnings: number }>(ctx.db.get("commerce"), "SELECT balance, earnings FROM points_balance WHERE account_id = ?", accountId);
  return r ?? { balance: 0, earnings: 0 };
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
 * Debit the payer and credit the payee's earnings minus the platform fee, in one transaction.
 * Earnings accrue even outside the creator program but can only be withdrawn after joining.
 */
export async function transfer(
  ctx: Ctx,
  input: { payerId: string; payeeId: string; points: number; paidReason: Reason; earnedReason: Reason; ref: { type: string; id: string }; idemKey: string },
): Promise<{ fee: number; net: number }> {
  if (input.points <= 0) throw new AppError("bad_request");
  const feePct = await ctx.config.get<number>("commerce.platform_fee_pct", 20);
  const fee = Math.floor((input.points * feePct) / 100);
  const net = input.points - fee;
  const db = ctx.db.primary("commerce");
  try {
    const results = await batch(db, [
      stmt(db, "UPDATE points_balance SET balance = balance - ?, updated_at = ? WHERE account_id = ? AND balance >= ?", input.points, ctx.now, input.payerId, input.points),
      // Each statement only runs if the previous one changed a row (changes() = 1)
      stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'balance', ?, ?, ?, ?, ? WHERE changes() = 1", newId(ctx.now), input.payerId, -input.points, input.paidReason, input.ref.type, input.ref.id, `${input.idemKey}:pay`, ctx.now),
      stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'earnings', ?, ?, ?, ?, ? WHERE changes() = 1", newId(ctx.now + 1), input.payeeId, net, input.earnedReason, input.ref.type, input.ref.id, `${input.idemKey}:earn`, ctx.now),
      stmt(
        db,
        `INSERT INTO points_balance (account_id, earnings, updated_at) SELECT ?, ?, ? WHERE changes() = 1
         ON CONFLICT(account_id) DO UPDATE SET earnings = earnings + excluded.earnings, updated_at = excluded.updated_at`,
        input.payeeId,
        net,
        ctx.now,
      ),
    ]);
    if (!results[0]?.meta.changes) throw new AppError("payment_required", "insufficient points");
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (String(e).includes("idem_key")) return { fee, net }; // idempotent replay
    throw e;
  }
  return { fee, net };
}

export async function spend(ctx: Ctx, accountId: string, points: number, reason: Reason, ref: { type: string; id: string }, idemKey: string): Promise<void> {
  const db = ctx.db.primary("commerce");
  const [upd] = await batch(db, [
    stmt(db, "UPDATE points_balance SET balance = balance - ?, updated_at = ? WHERE account_id = ? AND balance >= ?", points, ctx.now, accountId, points),
    stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'balance', ?, ?, ?, ?, ? WHERE changes() = 1", newId(ctx.now), accountId, -points, reason, ref.type, ref.id, idemKey, ctx.now),
  ]);
  if (!upd?.meta.changes) throw new AppError("payment_required", "insufficient points");
}

export async function tip(ctx: Ctx, fromId: string, toId: string, points: number, subject: { type: string; id: string } | null, note: string | null, idemKey: string): Promise<string> {
  if (fromId === toId) throw new AppError("bad_request");
  const id = newId(ctx.now);
  await transfer(ctx, { payerId: fromId, payeeId: toId, points, paidReason: "tip_sent", earnedReason: "tip_received", ref: { type: "tip", id }, idemKey });
  await run(ctx.db.get("commerce"), "INSERT INTO tips (id, from_id, to_id, points, subject, subject_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, fromId, toId, points, subject?.type ?? null, subject?.id ?? null, note, ctx.now);
  await ctx.jobs.dispatch({ type: "notify", accountId: toId, kind: "tip", actorId: fromId, subjectId: id });
  return id;
}

export async function hasUnlocked(ctx: Ctx, accountId: string, seriesId: string, episodeIdx: number): Promise<boolean> {
  const r = await one(ctx.db.get("commerce"), "SELECT 1 FROM unlocks WHERE account_id = ? AND series_id = ? AND episode_idx IN (0, ?)", accountId, seriesId, episodeIdx);
  return !!r;
}

export async function recordUnlock(ctx: Ctx, accountId: string, seriesId: string, episodeIdx: number, points: number): Promise<void> {
  await run(ctx.db.primary("commerce"), "INSERT OR IGNORE INTO unlocks (account_id, series_id, episode_idx, points, created_at) VALUES (?, ?, ?, ?, ?)", accountId, seriesId, episodeIdx, points, ctx.now);
}

/** Create an order (points, subscription, extra Character slot) and redirect to the local payment provider */
export async function checkout(ctx: Ctx, accountId: string, input: { kind: "points" | "subscription" | "character_slot"; sku: string; amountMinor: number; currency: string; description: string; returnUrl: string }): Promise<{ orderId: string; redirectUrl: string }> {
  const orderId = newId(ctx.now);
  const { redirectUrl, providerRef } = await ctx.payments.createCheckout({ orderId, amountMinor: input.amountMinor, currency: input.currency, description: input.description, returnUrl: input.returnUrl });
  await run(
    ctx.db.get("commerce"),
    "INSERT INTO orders (id, account_id, kind, sku, amount_minor, currency, status, provider, provider_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
    orderId,
    accountId,
    input.kind,
    input.sku,
    input.amountMinor,
    input.currency,
    ctx.payments.id,
    providerRef,
    ctx.now,
  );
  return { orderId, redirectUrl };
}
