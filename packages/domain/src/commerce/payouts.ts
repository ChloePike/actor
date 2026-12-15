/**
 * Creator payouts. Requesting debits earnings immediately (no double spend while under review);
 * rejection or a failed transfer puts the points back. Lifecycle:
 * requested -> approved (admin) -> processing -> paid | failed, or requested -> rejected.
 */
import type { PayoutMethodKind, PayoutMethodView, PayoutQuote, PayoutStatus, PayoutView } from "@app/contracts";
import { AppError, newId } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import type { Ctx } from "../context.ts";
import { cutPct } from "./cuts.ts";

interface PayoutRow { id: string; account_id: string; points: number; amount_minor: number; currency: string; fee_minor: number; status: PayoutStatus; destination_ref: string | null; note: string | null; created_at: number; updated_at: number }

function toPayout(r: PayoutRow): PayoutView {
  return { id: r.id, accountId: r.account_id, points: r.points, amountMinor: r.amount_minor, feeMinor: r.fee_minor, currency: r.currency, status: r.status, note: r.note, createdAt: r.created_at, updatedAt: r.updated_at };
}

export async function payoutMethod(ctx: Ctx, accountId: string): Promise<PayoutMethodView | null> {
  const r = await one<{ method: PayoutMethodKind | ""; masked: string; ready: number }>(ctx.db.get("commerce"), "SELECT method, masked, ready FROM payout_methods WHERE account_id = ?", accountId);
  return r && { method: r.method || null, masked: r.masked, ready: !!r.ready };
}

/** Starts (or resumes) onboarding on the provider's page; details never pass through us */
export async function startPayoutSetup(ctx: Ctx, accountId: string, returnUrl: string): Promise<{ redirectUrl: string }> {
  const db = ctx.db.primary("commerce");
  const existing = await one<{ provider_ref: string }>(db, "SELECT provider_ref FROM payout_methods WHERE account_id = ?", accountId);
  const { providerRef, redirectUrl } = await ctx.payments.startPayoutOnboarding({ accountId, providerRef: existing?.provider_ref ?? null, returnUrl });
  if (!existing) await run(db, "INSERT INTO payout_methods (account_id, method, provider_ref, masked, ready, updated_at) VALUES (?, '', ?, '', 0, ?)", accountId, providerRef, ctx.now);
  return { redirectUrl };
}

/** Called when the user returns from onboarding */
export async function refreshPayoutMethod(ctx: Ctx, accountId: string): Promise<PayoutMethodView | null> {
  const db = ctx.db.primary("commerce");
  const row = await one<{ provider_ref: string }>(db, "SELECT provider_ref FROM payout_methods WHERE account_id = ?", accountId);
  if (!row) return null;
  const d = await ctx.payments.payoutDestination(row.provider_ref);
  await run(db, "UPDATE payout_methods SET method = ?, masked = ?, ready = ?, updated_at = ? WHERE account_id = ?", d.method, d.masked, d.ready ? 1 : 0, ctx.now, accountId);
  return { method: d.method, masked: d.masked, ready: d.ready };
}

/** Quote shown on the withdraw form and charged on request */
export async function payoutQuote(ctx: Ctx, accountId: string, points: number): Promise<PayoutQuote> {
  const [cents, feePct, currency, minPoints] = await Promise.all([
    ctx.config.get<number>("points.usd_cents_per_point", 1),
    cutPct(ctx, accountId, "payout"),
    ctx.config.get<string>("payout.currency", "USD"),
    ctx.config.get<number>("payout.min_points", 5000),
  ]);
  const amountMinor = Math.floor(points * cents);
  return { amountMinor, feeMinor: Math.floor((amountMinor * feePct) / 100), currency, minPoints };
}

export async function requestPayout(ctx: Ctx, accountId: string, points: number, idemKey: string): Promise<string> {
  const quote = await payoutQuote(ctx, accountId, points);
  if (!Number.isInteger(points) || points < quote.minPoints) throw new AppError("bad_request", "below minimum payout", { minPoints: quote.minPoints });
  const db = ctx.db.primary("commerce");
  const dest = await one<{ provider_ref: string }>(db, "SELECT provider_ref FROM payout_methods WHERE account_id = ? AND ready = 1", accountId);
  if (!dest) throw new AppError("bad_request", "payout method not set up");

  // A retried request returns the payout the first attempt created (checked first: by then the debit no longer fits)
  const idem = `payout:${accountId}:${idemKey}`;
  const prev = await one<{ ref_id: string }>(db, "SELECT ref_id FROM points_ledger WHERE idem_key = ?", idem);
  if (prev) return prev.ref_id;

  const id = newId(ctx.now);
  try {
    const [debit] = await batch(db, [
      stmt(db, "UPDATE points_balance SET earnings = earnings - ?, updated_at = ? WHERE account_id = ? AND earnings >= ?", points, ctx.now, accountId, points),
      stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'earnings', 'payout', 'payout', ?, ?, ? WHERE changes() = 1", newId(ctx.now), accountId, -points, id, idem, ctx.now),
      stmt(
        db,
        `INSERT INTO payouts (id, account_id, points, amount_minor, currency, fee_minor, status, destination_ref, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ? WHERE changes() = 1`,
        id, accountId, points, quote.amountMinor, quote.currency, quote.feeMinor, dest.provider_ref, ctx.now, ctx.now,
      ),
    ]);
    if (!debit?.meta.changes) throw new AppError("payment_required", "insufficient earnings");
  } catch (e) {
    if (e instanceof AppError || !String(e).includes("idem_key")) throw e;
    // Concurrent retry won the race
    return (await one<{ ref_id: string }>(db, "SELECT ref_id FROM points_ledger WHERE idem_key = ?", idem))?.ref_id ?? id;
  }
  return id;
}

export async function payoutsOf(ctx: Ctx, accountId: string, before: string | null, limit: number) {
  const rows = await many<PayoutRow>(
    ctx.db.get("commerce"),
    `SELECT * FROM payouts WHERE account_id = ? ${before ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    ...(before ? [accountId, before, limit] : [accountId, limit]),
  );
  return rows.map(toPayout);
}

export async function payoutQueue(ctx: Ctx, status: PayoutStatus, after: string | null, limit: number) {
  const rows = await many<PayoutRow>(
    ctx.db.get("commerce"),
    `SELECT * FROM payouts WHERE status = ? ${after ? "AND id > ?" : ""} ORDER BY id LIMIT ?`,
    ...(after ? [status, after, limit] : [status, limit]),
  );
  return rows.map(toPayout);
}

/** Admin review. Approval hands the transfer to the jobs worker. */
export async function reviewPayout(ctx: Ctx, payoutId: string, approve: boolean, note: string | null): Promise<void> {
  if (!approve) return returnPayout(ctx, payoutId, ["requested"], "rejected", note);
  const r = await run(ctx.db.primary("commerce"), "UPDATE payouts SET status = 'approved', note = ?, updated_at = ? WHERE id = ? AND status = 'requested'", note, ctx.now, payoutId);
  if (!r.meta.changes) throw new AppError("conflict");
  await ctx.jobs.dispatch({ type: "payout.process", payoutId });
}

/** Jobs worker. payoutId is the provider's idempotency key, so a retried job never pays twice. */
export async function processPayout(ctx: Ctx, payoutId: string): Promise<void> {
  const db = ctx.db.primary("commerce");
  const p = await one<PayoutRow>(db, "SELECT * FROM payouts WHERE id = ?", payoutId);
  if (!p || (p.status !== "approved" && p.status !== "processing") || !p.destination_ref) return;
  await run(db, "UPDATE payouts SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'approved'", ctx.now, payoutId);
  const res = await ctx.payments.payout({ payoutId, amountMinor: p.amount_minor - p.fee_minor, currency: p.currency, destinationRef: p.destination_ref });
  await run(db, "UPDATE payouts SET provider_ref = ?, updated_at = ? WHERE id = ?", res.providerRef, ctx.now, payoutId);
  if (res.status === "paid") await settlePayout(ctx, payoutId, "paid");
}

/** Final result, from the provider webhook or an admin settling a stuck transfer by hand */
export async function settlePayout(ctx: Ctx, payoutId: string, status: "paid" | "failed", note: string | null = null): Promise<void> {
  if (status === "failed") return returnPayout(ctx, payoutId, ["approved", "processing"], "failed", note);
  await run(ctx.db.primary("commerce"), "UPDATE payouts SET status = 'paid', updated_at = ? WHERE id = ? AND status IN ('approved', 'processing')", ctx.now, payoutId);
}

/** Close the payout and credit the points back to earnings, in one transaction */
async function returnPayout(ctx: Ctx, payoutId: string, from: PayoutStatus[], to: "rejected" | "failed", note: string | null): Promise<void> {
  const db = ctx.db.primary("commerce");
  const p = await one<PayoutRow>(db, "SELECT * FROM payouts WHERE id = ?", payoutId);
  if (!p) throw new AppError("not_found");
  if (!from.includes(p.status)) {
    if (p.status === to) return;
    throw new AppError("conflict");
  }
  await batch(db, [
    stmt(db, `UPDATE payouts SET status = ?, note = ?, updated_at = ? WHERE id = ? AND status IN (${from.map(() => "?").join(", ")})`, to, note, ctx.now, payoutId, ...from),
    stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'earnings', 'refund', 'payout', ?, ?, ? WHERE changes() = 1", newId(ctx.now), p.account_id, p.points, payoutId, `payout-return:${payoutId}`, ctx.now),
    stmt(db, "UPDATE points_balance SET earnings = earnings + ?, updated_at = ? WHERE account_id = ? AND changes() = 1", p.points, ctx.now, p.account_id),
  ]);
}
