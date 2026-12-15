/**
 * Creator payouts in USD stablecoins (USDC, USDT) on the networks in payout.crypto.networks. Requesting debits
 * withdrawable earnings immediately (no double spend while under review); rejection or a failed send puts the points
 * back. Lifecycle: requested -> approved (staff) -> sent (tx hash) | failed, or requested -> rejected.
 * Sending goes through ctx.stablecoins; in the built-in manual mode staff send from the treasury and record the hash.
 */
import { EARNING_REASONS, isPayoutAddress, isTxHash, type EarningReason, type EarningsSummary, type LegacyPayoutsResult, type PayoutMethodView, type PayoutNetwork, type PayoutNetworks, type PayoutNetworkView, type PayoutQuote, type PayoutSource, type PayoutStatus, type PayoutView, type StableToken } from "@app/contracts";
import { AppError, idFloor, newId } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import { cutPct } from "./cuts.ts";
import { earningsOf } from "./earnings.ts";

/** Stablecoins are USD-pegged: amounts are USD cents, 1 token = 100 */
export const PAYOUT_CURRENCY = "USD";
const HOUR = 3_600_000;

interface PayoutRow {
  id: string;
  account_id: string;
  requested_by: string;
  points: number;
  amount_minor: number;
  currency: string;
  fee_minor: number;
  status: PayoutStatus;
  network: string | null;
  token: StableToken | null;
  address: string | null;
  tx_hash: string | null;
  note: string | null;
  created_at: number;
  updated_at: number;
}

export async function payoutNetworks(ctx: Ctx): Promise<PayoutNetworks> {
  return ctx.config.get<PayoutNetworks>("payout.crypto.networks", CONFIG_DEFAULTS["payout.crypto.networks"]);
}

export function networkViews(networks: PayoutNetworks): PayoutNetworkView[] {
  return Object.entries(networks).map(([id, n]) => ({ id, name: n.name, family: n.family, tokens: n.tokens, minPoints: n.minPoints, feeMinor: n.feeMinor }));
}

function toPayout(r: PayoutRow, networks: PayoutNetworks): PayoutView {
  const net = r.network ? networks[r.network] : undefined;
  return {
    id: r.id,
    accountId: r.account_id,
    requestedBy: r.requested_by,
    points: r.points,
    amountMinor: r.amount_minor,
    feeMinor: r.fee_minor,
    currency: r.currency,
    network: r.network,
    token: r.token,
    address: r.address,
    txHash: r.tx_hash,
    explorerUrl: net && r.tx_hash ? net.explorer.replace("{tx}", encodeURIComponent(r.tx_hash)) : null,
    status: r.status,
    note: r.note,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function payoutMethod(ctx: Ctx, accountId: string): Promise<PayoutMethodView | null> {
  const r = await one<{ network: string; token: StableToken; address: string; usable_at: number }>(ctx.db.get("commerce"), "SELECT network, token, address, usable_at FROM payout_methods WHERE account_id = ?", accountId);
  return r && { network: r.network, token: r.token, address: r.address, usableAt: r.usable_at };
}

/**
 * Sets the payout address. The first one is usable at once; a changed one only after
 * payout.address_change_hold_hours, so a taken-over account cannot redirect a payout before the owner notices.
 * The account is notified either way.
 */
export async function setPayoutMethod(ctx: Ctx, accountId: string, input: { network: string; token: StableToken; address: string }): Promise<PayoutMethodView> {
  const networks = await payoutNetworks(ctx);
  const net: PayoutNetwork | undefined = Object.hasOwn(networks, input.network) ? networks[input.network] : undefined;
  if (!net || !net.tokens.includes(input.token)) throw new AppError("bad_request", "network or token not offered");
  if (!isPayoutAddress(net.family, input.address)) throw new AppError("payout_address_invalid", "address does not match the network");
  const db = ctx.db.primary("commerce");
  const [prev, holdHours] = await Promise.all([
    one<{ network: string; token: string; address: string; usable_at: number }>(db, "SELECT network, token, address, usable_at FROM payout_methods WHERE account_id = ?", accountId),
    ctx.config.get<number>("payout.address_change_hold_hours", CONFIG_DEFAULTS["payout.address_change_hold_hours"]),
  ]);
  if (prev && prev.network === input.network && prev.token === input.token && prev.address === input.address) {
    return { network: prev.network, token: input.token, address: prev.address, usableAt: prev.usable_at };
  }
  // Only a new address is held; switching the token on the same address and network is not a new destination
  const sameAddress = prev && prev.network === input.network && prev.address === input.address;
  const usableAt = !prev ? ctx.now : sameAddress ? prev.usable_at : ctx.now + holdHours * HOUR;
  await run(
    db,
    `INSERT INTO payout_methods (account_id, network, token, address, usable_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET network = excluded.network, token = excluded.token, address = excluded.address, usable_at = excluded.usable_at, updated_at = excluded.updated_at`,
    accountId, input.network, input.token, input.address, usableAt, ctx.now,
  );
  await ctx.jobs.dispatch({ type: "notify", accountId, kind: "payout_method_changed", actorId: "", subjectId: accountId });
  return { network: input.network, token: input.token, address: input.address, usableAt };
}

/** Weekdays (UTC) between two instants */
function businessDays(from: number, to: number): number {
  let n = 0;
  for (let t = from + 86_400_000; t <= to; t += 86_400_000) if (![0, 6].includes(new Date(t).getUTCDay())) n++;
  return n;
}

/**
 * 10-minute cron: payout requests still waiting for review after payout.review_days business days, each returned
 * once (overdue_at), for the staff inbox.
 */
export async function overduePayouts(ctx: Ctx): Promise<Array<{ id: string; accountId: string; days: number }>> {
  const days = await ctx.config.get<number>("payout.review_days", 3);
  if (!(days > 0)) return [];
  const db = ctx.db.primary("commerce");
  // Business days never exceed calendar days, so only requests older than `days` calendar days can be overdue
  const rows = await many<{ id: string; account_id: string; created_at: number }>(
    db,
    "SELECT id, account_id, created_at FROM payouts INDEXED BY payouts_status WHERE status = 'requested' AND id < ? AND overdue_at IS NULL ORDER BY id LIMIT 100",
    idFloor(ctx.now - days * 86_400_000),
  );
  const late = rows.map((r) => ({ id: r.id, accountId: r.account_id, days: businessDays(r.created_at, ctx.now) })).filter((r) => r.days >= days);
  if (late.length) await batch(db, late.map((r) => stmt(db, "UPDATE payouts SET overdue_at = ? WHERE id = ? AND overdue_at IS NULL", ctx.now, r.id)));
  return late;
}

/** Quote shown on the withdraw form and charged on request: payout fee (a cut, overridable per account) plus the flat network fee */
export async function payoutQuote(ctx: Ctx, requesterId: string, points: number): Promise<PayoutQuote> {
  const [cents, feePct, networks, method, floor] = await Promise.all([
    ctx.config.get<number>("points.usd_cents_per_point", CONFIG_DEFAULTS["points.usd_cents_per_point"]),
    cutPct(ctx, requesterId, "payout"),
    payoutNetworks(ctx),
    payoutMethod(ctx, requesterId),
    ctx.config.get<number>("payout.min_points", 0),
  ]);
  const net = method && Object.hasOwn(networks, method.network) ? networks[method.network] : undefined;
  const amountMinor = Math.floor(points * cents);
  const networkFeeMinor = net?.feeMinor ?? 0;
  const minPoints = Math.max(floor, net?.minPoints ?? Math.min(...Object.values(networks).map((n) => n.minPoints), Number.MAX_SAFE_INTEGER));
  return { amountMinor, feeMinor: Math.floor((amountMinor * feePct) / 100) + networkFeeMinor, networkFeeMinor, currency: PAYOUT_CURRENCY, minPoints };
}

/**
 * Whose earnings the requester may withdraw: their own, or a Character they own (not one they only manage). The
 * money always goes to the requester's own payout method.
 */
export async function requireWithdrawSource(ctx: Ctx, requesterId: string, accountId: string): Promise<void> {
  if (accountId === requesterId) return;
  const c = await one(ctx.db.get("core"), "SELECT 1 AS x FROM accounts WHERE id = ? AND owner_id = ? AND kind = 'character'", accountId, requesterId);
  if (!c) throw new AppError("forbidden");
}

/** The requester and the Characters they own, with their earnings; Characters with no earnings at all are left out */
export async function payoutSources(ctx: Ctx, requesterId: string): Promise<PayoutSource[]> {
  const rows = await many<{ id: string; username: string; display_name: string; kind: string }>(
    ctx.db.get("core"),
    `SELECT id, username, display_name, kind FROM accounts WHERE id = ?1
     UNION ALL SELECT id, username, display_name, kind FROM accounts INDEXED BY accounts_owner WHERE owner_id = ?1 AND kind = 'character' AND status <> 'deleted'`,
    requesterId,
  );
  const out = await Promise.all(rows.map(async (r) => ({ accountId: r.id, username: r.username, displayName: r.display_name, character: r.kind === "character", earnings: await earningsOf(ctx, r.id) })));
  return out.filter((s) => !s.character || s.earnings.available || s.earnings.pending);
}

export async function requestPayout(ctx: Ctx, requesterId: string, accountId: string, points: number, idemKey: string): Promise<string> {
  await requireWithdrawSource(ctx, requesterId, accountId);
  const db = ctx.db.primary("commerce");
  // A retried request returns the payout the first attempt created (checked first: by then the debit no longer fits)
  const idem = `payout:${requesterId}:${idemKey}`;
  const prev = await one<{ ref_id: string }>(db, "SELECT ref_id FROM points_ledger WHERE idem_key = ?", idem);
  if (prev) return prev.ref_id;

  const [quote, method, networks] = await Promise.all([payoutQuote(ctx, requesterId, points), one<{ network: string; token: string; address: string; usable_at: number }>(db, "SELECT network, token, address, usable_at FROM payout_methods WHERE account_id = ?", requesterId), payoutNetworks(ctx)]);
  if (!method || !Object.hasOwn(networks, method.network)) throw new AppError("payout_method_missing", "payout method not set up");
  if (method.usable_at > ctx.now) throw new AppError("payout_method_on_hold", "new payout address on hold", { usableAt: method.usable_at });
  if (!Number.isInteger(points) || points < quote.minPoints) throw new AppError("payout_below_minimum", "below minimum payout", { minPoints: quote.minPoints });
  if (quote.feeMinor >= quote.amountMinor) throw new AppError("payout_below_minimum", "fees exceed the amount", { minPoints: quote.minPoints });

  const id = newId(ctx.now);
  try {
    // Only withdrawable earnings: the balance minus what is still held (earnings.ts)
    const [debit] = await batch(db, [
      stmt(
        db,
        `UPDATE points_balance SET earnings = earnings - ?3, updated_at = ?2 WHERE account_id = ?1
           AND earnings - (SELECT COALESCE(SUM(remaining), 0) FROM earning_holds WHERE account_id = ?1 AND available_at > ?2 AND remaining > 0) >= ?3`,
        accountId, ctx.now, points,
      ),
      stmt(db, "INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) SELECT ?, ?, ?, 'earnings', 'payout', 'payout', ?, ?, ? WHERE changes() = 1", newId(ctx.now), accountId, -points, id, idem, ctx.now),
      stmt(
        db,
        `INSERT INTO payouts (id, account_id, requested_by, points, amount_minor, currency, fee_minor, status, network, token, address, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?, ?, ? WHERE changes() = 1`,
        id, accountId, requesterId, points, quote.amountMinor, quote.currency, quote.feeMinor, method.network, method.token, method.address, ctx.now, ctx.now,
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

/** Payouts the person requested (any source), or of one earnings account; newest first */
export async function payoutsOf(ctx: Ctx, by: { requestedBy: string } | { accountId: string }, before: string | null, limit: number): Promise<PayoutView[]> {
  const [col, value] = "requestedBy" in by ? ["requested_by", by.requestedBy] : ["account_id", by.accountId];
  const [rows, networks] = await Promise.all([
    many<PayoutRow>(
      ctx.db.get("commerce"),
      `SELECT * FROM payouts WHERE ${col} = ? ${before ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
      ...(before ? [value, before, limit] : [value, limit]),
    ),
    payoutNetworks(ctx),
  ]);
  return rows.map((r) => toPayout(r, networks));
}

export async function payoutQueue(ctx: Ctx, status: PayoutStatus, after: string | null, limit: number): Promise<PayoutView[]> {
  const [rows, networks] = await Promise.all([
    many<PayoutRow>(
      ctx.db.get("commerce"),
      `SELECT * FROM payouts WHERE status = ? ${after ? "AND id > ?" : ""} ORDER BY id LIMIT ?`,
      ...(after ? [status, after, limit] : [status, limit]),
    ),
    payoutNetworks(ctx),
  ]);
  return rows.map((r) => toPayout(r, networks));
}

/** Staff review. Approval hands the payout to the jobs worker, which leaves it for staff in manual mode. */
export async function reviewPayout(ctx: Ctx, payoutId: string, approve: boolean, note: string | null): Promise<void> {
  if (!approve) return returnPayout(ctx, payoutId, ["requested"], "rejected", note);
  const r = await run(ctx.db.primary("commerce"), "UPDATE payouts SET status = 'approved', note = ?, updated_at = ? WHERE id = ? AND status = 'requested'", note, ctx.now, payoutId);
  if (!r.meta.changes) throw new AppError("conflict");
  await ctx.jobs.dispatch({ type: "payout.process", payoutId });
}

/** Jobs worker: an automated sender sends now; payoutId is its idempotency key, so a retried job never pays twice. */
export async function processPayout(ctx: Ctx, payoutId: string): Promise<void> {
  const db = ctx.db.primary("commerce");
  const p = await one<PayoutRow>(db, "SELECT * FROM payouts WHERE id = ?", payoutId);
  if (!p || (p.status !== "approved" && p.status !== "processing") || !p.network || !p.token || !p.address) return;
  if (ctx.stablecoins.mode === "manual") return;
  await run(db, "UPDATE payouts SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'approved'", ctx.now, payoutId);
  const res = await ctx.stablecoins.send({ payoutId, network: p.network, token: p.token, address: p.address, amountMinor: p.amount_minor - p.fee_minor, currency: p.currency });
  if (res) await markSent(ctx, payoutId, res.txHash, null);
}

/** Staff recorded the transaction they sent (or an automated sender reported it). The hash must fit the network. */
export async function markSent(ctx: Ctx, payoutId: string, txHash: string, note: string | null): Promise<void> {
  const db = ctx.db.primary("commerce");
  const [p, networks] = await Promise.all([one<PayoutRow>(db, "SELECT * FROM payouts WHERE id = ?", payoutId), payoutNetworks(ctx)]);
  if (!p) throw new AppError("not_found");
  if (p.status === "sent" && p.tx_hash === txHash) return;
  const net = p.network && Object.hasOwn(networks, p.network) ? networks[p.network] : undefined;
  if (!net || !isTxHash(net.family, txHash)) throw new AppError("tx_hash_invalid", "transaction hash does not match the network");
  const r = await run(db, "UPDATE payouts SET status = 'sent', tx_hash = ?, note = COALESCE(?, note), updated_at = ? WHERE id = ? AND status IN ('approved', 'processing')", txHash, note, ctx.now, payoutId);
  if (!r.meta.changes) throw new AppError("conflict");
  await ctx.jobs.dispatch({ type: "notify", accountId: p.requested_by, kind: "payout_sent", actorId: "", subjectId: payoutId });
}

/** The send failed: the points go back to the earnings they came from */
export async function failPayout(ctx: Ctx, payoutId: string, note: string | null): Promise<void> {
  return returnPayout(ctx, payoutId, ["approved", "processing"], "failed", note);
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

/**
 * One-off after migration commerce/0010: payouts requested under Stripe Connect have no network and can no longer be
 * sent. Rejects the ones still requested and returns their points (returnPayout, so a rerun changes nothing). Approved
 * and processing ones may have reached Stripe already, so they are only listed for staff.
 */
export async function rejectLegacyPayouts(ctx: Ctx): Promise<LegacyPayoutsResult> {
  const db = ctx.db.primary("commerce");
  const rows = await many<{ id: string; status: PayoutStatus }>(
    db,
    "SELECT id, status FROM payouts INDEXED BY payouts_status WHERE status IN ('requested', 'approved', 'processing') AND network IS NULL ORDER BY id",
  );
  const rejected: string[] = [];
  for (const r of rows) {
    if (r.status !== "requested") continue;
    await returnPayout(ctx, r.id, ["requested"], "rejected", "legacy: no payout network");
    rejected.push(r.id);
  }
  return { rejected, unresolved: rows.filter((r) => r.status !== "requested").map((r) => r.id) };
}

/**
 * Earnings of the requester and the Characters it owns in [from, to): net per reason from the earnings credits, gross
 * from the payer's debit of the same transfer (idem keys `<key>:earn` / `<key>:pay`). Ledger ids start with their time,
 * so the range is an id range on the account index.
 */
export async function earningsSummary(ctx: Ctx, requesterId: string, from: number, to: number): Promise<EarningsSummary> {
  const owned = await many<{ id: string; username: string; display_name: string; avatar_key: string | null; kind: string }>(
    ctx.db.get("core"),
    `SELECT id, username, display_name, avatar_key, kind FROM accounts WHERE id = ?1
     UNION ALL SELECT id, username, display_name, avatar_key, kind FROM accounts INDEXED BY accounts_owner WHERE owner_id = ?1 AND kind = 'character' AND status <> 'deleted'`,
    requesterId,
  );
  const rows = await many<{ account_id: string; reason: EarningReason; net: number; gross: number }>(
    ctx.db.get("commerce"),
    `SELECT e.account_id, e.reason, SUM(e.delta) AS net, SUM(COALESCE(-p.delta, e.delta)) AS gross
     FROM points_ledger e INDEXED BY points_ledger_account
     LEFT JOIN points_ledger p ON p.idem_key = substr(e.idem_key, 1, length(e.idem_key) - 5) || ':pay'
     WHERE e.account_id IN (SELECT value FROM json_each(?1)) AND e.id >= ?2 AND e.id < ?3 AND e.bucket = 'earnings'
       AND e.reason IN (SELECT value FROM json_each(?4))
     GROUP BY e.account_id, e.reason`,
    JSON.stringify(owned.map((a) => a.id)), idFloor(from), idFloor(to), JSON.stringify(EARNING_REASONS),
  );
  const items = EARNING_REASONS.map((reason) => {
    const of = rows.filter((r) => r.reason === reason);
    return { reason, points: of.reduce((n, r) => n + r.net, 0), gross: of.reduce((n, r) => n + r.gross, 0) };
  }).filter((x) => x.gross > 0);
  const total = items.reduce((n, x) => n + x.points, 0);
  const gross = items.reduce((n, x) => n + x.gross, 0);
  const accounts = owned
    .map((a) => ({ accountId: a.id, username: a.username, displayName: a.display_name, avatar: a.avatar_key ? ctx.media.publicUrl(a.avatar_key) : null, character: a.kind === "character", points: rows.filter((r) => r.account_id === a.id).reduce((n, r) => n + r.net, 0) }))
    .filter((a) => a.points > 0)
    .sort((a, b) => b.points - a.points);
  return { items, total, gross, fee: gross - total, accounts };
}
