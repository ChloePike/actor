import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { manualStablecoinPayouts, newId, sandboxPaymentProvider, type Job } from "@app/core";
import { beforeEach, describe, expect, it } from "vitest";
import { CONFIG_DEFAULTS, entitlementsOf } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import { applyPaymentEvent, balance, createOrder, earningsOf, failPayout, holdFor, grantFreeMonthly, grantedSince, ordersOf, markSent, overduePayouts, payoutQuote, payoutsOf, processPayout, processRefund, rejectLegacyPayouts, requestPayout, requestRefund, reviewPayout, setPayoutMethod, spend, subscriptionTick, subscriptionsOf, transfer, tip } from "./index.ts";

const DAY = 86_400_000;
const opts = { returnUrl: (id: string) => `https://app.test/points?order=${id}`, describe: () => "item" };
const migrations = new URL("../../../db/migrations/", import.meta.url).pathname;

/** Just enough of D1 over node:sqlite: batch() is one transaction, like D1 */
function d1(name: "core" | "commerce") {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(migrations + name).sort()) db.exec(readFileSync(`${migrations}${name}/${f}`, "utf8"));
  const exec = (sql: string, params: unknown[]) => {
    const s = db.prepare(sql);
    if (/^\s*select|returning/i.test(sql)) return { results: s.all(...(params as never[])), meta: { changes: 0 } };
    const r = s.run(...(params as never[]));
    return { results: [], meta: { changes: Number(r.changes) } };
  };
  const prepare = (sql: string) => ({
    bind: (...params: unknown[]) => ({
      sql,
      params,
      first: async () => exec(sql, params).results[0] ?? null,
      all: async () => exec(sql, params),
      run: async () => exec(sql, params),
    }),
  });
  return {
    raw: db,
    prepare,
    async batch(stmts: Array<{ sql: string; params: unknown[] }>) {
      db.exec("BEGIN");
      try {
        const out = stmts.map((s) => exec(s.sql, s.params));
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

let core: ReturnType<typeof d1>;
let commerce: ReturnType<typeof d1>;
let jobs: Job[];
let ctx: Ctx;
const config: Record<string, unknown> = { ...CONFIG_DEFAULTS };

function at(now: number): Ctx {
  return { ...ctx, now };
}

beforeEach(() => {
  core = d1("core");
  commerce = d1("commerce");
  jobs = [];
  core.raw.exec("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('u1', 'human', 'u1', 'U1', 0, 0)");
  const dbs = { core, commerce } as Record<string, unknown>;
  ctx = {
    db: { get: (n: string) => dbs[n], primary: (n: string) => dbs[n] },
    jobs: { dispatch: async (j: Job) => void jobs.push(j), dispatchMany: async (js: Job[]) => void jobs.push(...js) },
    config: { get: async (k: string, d: unknown) => config[k] ?? d, invalidate: () => {} },
    realtime: { toAccount: async () => {}, bumpCounter: async () => {} },
    media: { presignPut: async () => ({}), publicUrl: (k: string) => k },
    payments: sandboxPaymentProvider("secret", "https://app.test"),
    stablecoins: manualStablecoinPayouts,
    log: { debug() {}, info() {}, warn() {}, error() {}, child() { return this; } },
    now: 1_000 * DAY,
    viewer: null,
  } as unknown as Ctx;
});

const tier = () => (core.raw.prepare("SELECT tier FROM accounts WHERE id = 'u1'").get() as { tier: number }).tier;
const verified = () => (core.raw.prepare("SELECT verified FROM accounts WHERE id = 'u1'").get() as { verified: string | null }).verified;
const orderStatus = (id: string) => (commerce.raw.prepare("SELECT status FROM orders WHERE id = ?").get(id) as { status: string }).status;
const ledger = (reason: string) => commerce.raw.prepare("SELECT delta FROM points_ledger WHERE account_id = 'u1' AND reason = ? ORDER BY id").all(reason).map((r) => (r as { delta: number }).delta);
/** A plan order from before memberships renewed on their own (a prepaid period), settled by the order's payment */
async function prepaidOrder(c: Ctx, planId: string): Promise<{ orderId: string }> {
  const plan = commerce.raw.prepare("SELECT period_days, price_minor, currency FROM plans WHERE id = ?").get(planId) as { period_days: number; price_minor: number; currency: string };
  const orderId = newId(c.now);
  commerce.raw
    .prepare("INSERT INTO orders (id, account_id, kind, sku, quantity, amount_minor, currency, status, provider, provider_ref, created_at) VALUES (?, 'u1', 'subscription', ?, ?, ?, ?, 'pending', 'sandbox', ?, ?)")
    .run(orderId, planId, plan.period_days, plan.price_minor, plan.currency, `sbx_${orderId}`, c.now);
  return { orderId };
}

const paid = (orderId: string, amountMinor: number, eventId = `e_${orderId}`) => ({ kind: "order" as const, eventId, orderId, status: "paid" as const, amountMinor, currency: "USD" });

describe("orders", () => {
  it("credits a top-up once, however often the webhook is delivered", async () => {
    const { orderId, redirectUrl } = await createOrder(ctx, "u1", { kind: "points", sku: "p1200" }, opts);
    expect(redirectUrl).toContain("/api/v1/payments/sandbox/checkout?");
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 999));
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 999));
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 999, "other_event_id"));
    expect((await balance(ctx, "u1")).balance).toBe(1200);
    expect(orderStatus(orderId)).toBe("paid");
  });

  it("lists charged orders as billing records and sums the month's grants", async () => {
    const a = await createOrder(ctx, "u1", { kind: "points", sku: "p1200" }, opts);
    await createOrder(ctx, "u1", { kind: "points", sku: "p500" }, opts);
    const b = await prepaidOrder(at(ctx.now + 1000), "blue_year");
    await applyPaymentEvent(ctx, "sandbox", paid(a.orderId, 999));
    await applyPaymentEvent(ctx, "sandbox", paid(b.orderId, 7999));
    const page = await ordersOf(ctx, "u1", undefined, 1);
    expect(page.items.map((o) => o.id)).toEqual([b.orderId]);
    expect((await ordersOf(ctx, "u1", page.next!, 10)).items.map((o) => o.id)).toEqual([a.orderId]);
    expect(await grantedSince(ctx, "u1", ctx.now - DAY)).toBe(1000);
  });

  it("ignores a payment whose amount does not match the order", async () => {
    const { orderId } = await createOrder(ctx, "u1", { kind: "points", sku: "p500" }, opts);
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 1));
    expect((await balance(ctx, "u1")).balance).toBe(0);
    expect(orderStatus(orderId)).toBe("pending");
  });

  it("refund takes back only the unspent part of a top-up", async () => {
    const { orderId } = await createOrder(ctx, "u1", { kind: "points", sku: "p500" }, opts);
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 499));
    commerce.raw.exec("UPDATE points_balance SET balance = 200 WHERE account_id = 'u1'");
    const refund = { ...paid(orderId, 499, "r1"), status: "refunded" as const };
    await applyPaymentEvent(ctx, "sandbox", refund);
    await applyPaymentEvent(ctx, "sandbox", { ...refund, eventId: "r2" });
    expect((await balance(ctx, "u1")).balance).toBe(0);
    expect(orderStatus(orderId)).toBe("refunded");
  });
});

describe("subscriptions", () => {
  it("stacks renewals, starts upgrades now, grants monthly points and expires", async () => {
    const buy = async (planId: string, price: number, c = ctx) => {
      const { orderId } = await prepaidOrder(c, planId);
      await applyPaymentEvent(c, "sandbox", paid(orderId, price));
    };
    await buy("basic_month", 299);
    await buy("basic_month", 299);
    expect(tier()).toBe(1);
    let subs = await subscriptionsOf(ctx, "u1");
    expect(subs.map((s) => [s.start - ctx.now, s.end - ctx.now])).toEqual([[0, 30 * DAY], [30 * DAY, 60 * DAY]]);
    expect((await balance(ctx, "u1")).balance).toBe(300);
    expect(verified()).toBe(null);

    await buy("blue_year", 7999);
    expect(tier()).toBe(2);
    expect(verified()).toBe("blue");
    subs = await subscriptionsOf(ctx, "u1");
    expect(subs.find((s) => s.planId === "blue_year")?.start).toBe(ctx.now);

    // 31 days on: the first grants expire, then the second basic period and the blue year's second month both grant
    await subscriptionTick(at(ctx.now + 31 * DAY));
    expect((await balance(ctx, "u1")).balance).toBe(300 + 1000);
    expect(ledger("grant_expired").sort((a, b) => a - b)).toEqual([-1000, -300]);
    await subscriptionTick(at(ctx.now + 31 * DAY));
    expect((await balance(ctx, "u1")).balance).toBe(1300);

    await subscriptionTick(at(ctx.now + 366 * DAY));
    expect(tier()).toBe(0);
    expect(verified()).toBe(null);
  });

  it("a yearly plan grants twelve times", async () => {
    const { orderId } = await prepaidOrder(ctx, "blue_year");
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 7999));
    for (let day = 1; day < 365; day++) await subscriptionTick(at(ctx.now + day * DAY));
    expect(ledger("subscription_grant")).toEqual(Array(12).fill(1000));
    // The last grant covers the 5 days left after the twelfth 30-day window and expires with the period
    expect(await balance(at(ctx.now + 364 * DAY), "u1")).toMatchObject({ balance: 1000, granted: 1000, nextExpiry: { points: 1000, at: ctx.now + 365 * DAY } });
    await subscriptionTick(at(ctx.now + 365 * DAY));
    expect((await balance(ctx, "u1")).balance).toBe(0);
  });

  it("a refunded period pulls the queued one forward", async () => {
    const first = await prepaidOrder(ctx, "basic_month");
    await applyPaymentEvent(ctx, "sandbox", paid(first.orderId, 299));
    const second = await prepaidOrder(ctx, "basic_month");
    await applyPaymentEvent(ctx, "sandbox", paid(second.orderId, 299));
    const later = at(ctx.now + 10 * DAY);
    await applyPaymentEvent(later, "sandbox", { ...paid(first.orderId, 299, "r1"), status: "refunded" });
    const subs = await subscriptionsOf(later, "u1");
    expect(subs.map((s) => [s.start - later.now, s.end - later.now])).toEqual([[0, 30 * DAY]]);
    expect(tier()).toBe(1);
  });

  it("matches the currency regardless of case", async () => {
    commerce.raw.exec("UPDATE plans SET currency = 'usd' WHERE id = 'basic_month'");
    const { orderId } = await prepaidOrder(ctx, "basic_month");
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 299));
    expect(orderStatus(orderId)).toBe("paid");
  });

  it("never touches a gold check", async () => {
    core.raw.exec("UPDATE accounts SET verified = 'gold' WHERE id = 'u1'");
    const { orderId } = await prepaidOrder(ctx, "blue_month");
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 799));
    expect([tier(), verified()]).toEqual([2, "gold"]);
    await subscriptionTick(at(ctx.now + 31 * DAY));
    expect([tier(), verified()]).toEqual([0, "gold"]);
  });
});

const EVM = `0x${"a".repeat(40)}`;
const TX = `0x${"b".repeat(64)}`;

describe("payouts", () => {
  beforeEach(async () => {
    core.raw.exec("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES ('c1', 'character', 'c1', 'C1', 'u1', 0, 0), ('m1', 'human', 'm1', 'M1', NULL, 0, 0)");
    commerce.raw.exec("INSERT INTO points_balance (account_id, balance, earnings, updated_at) VALUES ('u1', 0, 8000, 0), ('c1', 0, 7000, 0), ('m1', 0, 0, 0)");
    await setPayoutMethod(ctx, "u1", { network: "base", token: "USDC", address: EVM });
  });

  it("debits earnings on request; staff approve, send by hand and record the hash", async () => {
    const id = await requestPayout(ctx, "u1", "u1", 5000, "k1");
    expect(await requestPayout(ctx, "u1", "u1", 5000, "k1")).toBe(id);
    expect((await balance(ctx, "u1")).earnings).toBe(3000);
    await reviewPayout(ctx, id, true, null);
    expect(jobs).toContainEqual({ type: "payout.process", payoutId: id });
    // Manual mode: the job leaves it for staff
    await processPayout(ctx, id);
    await expect(markSent(ctx, id, "0x123", null)).rejects.toMatchObject({ code: "tx_hash_invalid" });
    await markSent(ctx, id, TX, null);
    await markSent(ctx, id, TX, null);
    const [p] = await payoutsOf(ctx, { requestedBy: "u1" }, null, 10);
    // 50.00 USD, Base network fee 0.10
    expect(p).toMatchObject({ status: "sent", network: "base", token: "USDC", address: EVM, amountMinor: 5000, feeMinor: 10, txHash: TX, explorerUrl: `https://basescan.org/tx/${TX}` });
    expect(jobs).toContainEqual({ type: "notify", accountId: "u1", kind: "payout_sent", actorId: "", subjectId: id });
  });

  it("reports a request left unreviewed past the review days once, and applies the global minimum", async () => {
    const id = await requestPayout(ctx, "u1", "u1", 5000, "k1");
    expect(await overduePayouts(at(ctx.now + 2 * DAY))).toEqual([]);
    expect(await overduePayouts(at(ctx.now + 7 * DAY))).toEqual([{ id, accountId: "u1", days: 5 }]);
    expect(await overduePayouts(at(ctx.now + 8 * DAY))).toEqual([]);
    config["payout.min_points"] = 6000;
    expect((await payoutQuote(ctx, "u1", 5000)).minPoints).toBe(6000);
    config["payout.min_points"] = 0;
  });

  it("checks the address against the network and holds a changed address", async () => {
    await expect(setPayoutMethod(ctx, "u1", { network: "tron", token: "USDT", address: EVM })).rejects.toMatchObject({ code: "payout_address_invalid" });
    await expect(setPayoutMethod(ctx, "u1", { network: "tron", token: "USDC", address: `T${"A".repeat(33)}` })).rejects.toMatchObject({ code: "bad_request" });
    await expect(setPayoutMethod(ctx, "u1", { network: "solana", token: "USDC", address: "0OIl" + "1".repeat(30) })).rejects.toMatchObject({ code: "payout_address_invalid" });
    const changed = await setPayoutMethod(ctx, "u1", { network: "tron", token: "USDT", address: `T${"A".repeat(33)}` });
    expect(changed.usableAt).toBe(ctx.now + 48 * 3_600_000);
    expect(jobs.filter((j) => j.type === "notify" && j.kind === "payout_method_changed")).toHaveLength(2);
    await expect(requestPayout(ctx, "u1", "u1", 5000, "k2")).rejects.toMatchObject({ code: "payout_method_on_hold" });
    await requestPayout(at(changed.usableAt), "u1", "u1", 5000, "k2");
  });

  it("refuses without a method, below the network minimum or above the withdrawable earnings", async () => {
    await expect(requestPayout(ctx, "m1", "m1", 5000, "k0")).rejects.toMatchObject({ code: "payout_method_missing" });
    await expect(requestPayout(ctx, "u1", "u1", 100, "k2")).rejects.toMatchObject({ code: "payout_below_minimum" });
    await expect(requestPayout(ctx, "u1", "u1", 9000, "k3")).rejects.toMatchObject({ code: "payment_required" });
    await setPayoutMethod(ctx, "u1", { network: "ethereum", token: "USDT", address: EVM });
    await expect(requestPayout(at(ctx.now + 49 * 3_600_000), "u1", "u1", 8000, "k4")).rejects.toMatchObject({ code: "payout_below_minimum" });
    expect((await balance(ctx, "u1")).earnings).toBe(8000);
  });

  it("lets the owner, not a manager, withdraw a Character's earnings to the owner's method", async () => {
    await setPayoutMethod(ctx, "m1", { network: "base", token: "USDC", address: EVM });
    await expect(requestPayout(ctx, "m1", "c1", 5000, "x")).rejects.toMatchObject({ code: "forbidden" });
    const id = await requestPayout(ctx, "u1", "c1", 6000, "c");
    expect((await earningsOf(ctx, "c1")).available).toBe(1000);
    expect((await earningsOf(ctx, "u1")).available).toBe(8000);
    expect((await payoutsOf(ctx, { accountId: "c1" }, null, 10)).map((p) => [p.id, p.requestedBy])).toEqual([[id, "u1"]]);
    await reviewPayout(ctx, id, false, "bad details");
    expect((await earningsOf(ctx, "c1")).available).toBe(7000);
  });

  it("returns the points when rejected or when the send fails", async () => {
    const a = await requestPayout(ctx, "u1", "u1", 5000, "a");
    await reviewPayout(ctx, a, false, "bad details");
    await reviewPayout(ctx, a, false, "bad details");
    expect((await balance(ctx, "u1")).earnings).toBe(8000);

    const b = await requestPayout(ctx, "u1", "u1", 6000, "b");
    await reviewPayout(ctx, b, true, null);
    await failPayout(ctx, b, "bounced");
    await failPayout(ctx, b, "bounced");
    expect((await balance(ctx, "u1")).earnings).toBe(8000);
  });

  it("rejects payouts requested under Stripe Connect and returns their points, once", async () => {
    // Earnings were debited at request time, before the move to stablecoins
    commerce.raw.exec(`INSERT INTO payouts (id, account_id, requested_by, points, amount_minor, currency, status, created_at, updated_at) VALUES
      ('old-r', 'u1', 'u1', 3000, 3000, 'USD', 'requested', 0, 0), ('old-p', 'u1', 'u1', 1000, 1000, 'USD', 'processing', 0, 0)`);
    const id = await requestPayout(ctx, "u1", "u1", 5000, "k1");
    expect(await rejectLegacyPayouts(ctx)).toEqual({ rejected: ["old-r"], unresolved: ["old-p"] });
    expect(await rejectLegacyPayouts(ctx)).toEqual({ rejected: [], unresolved: ["old-p"] });
    expect((await balance(ctx, "u1")).earnings).toBe(6000);
    expect((await payoutsOf(ctx, { requestedBy: "u1" }, null, 10)).map((p) => [p.id, p.status]).sort()).toEqual([[id, "requested"], ["old-p", "processing"], ["old-r", "rejected"]]);
  });
});

describe("earnings hold", () => {
  const established = (id: string) => {
    core.raw.exec(`INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('${id}', 'human', '${id}', '${id}', 0, 0)`);
    commerce.raw.exec(`INSERT INTO payouts (id, account_id, requested_by, points, amount_minor, currency, status, created_at, updated_at) VALUES ('old-${id}', '${id}', '${id}', 5000, 5000, 'USD', 'sent', 0, 0)`);
  };

  it("keeps every credit pending for payout.hold_days, then makes it withdrawable", async () => {
    established("u2");
    commerce.raw.exec("INSERT INTO points_balance (account_id, balance, earnings, updated_at) VALUES ('u1', 1000, 0, 0), ('u2', 0, 100, 0)");
    await tip(ctx, "u1", "u2", 500, null, null, "t1");
    await tip(at(ctx.now + DAY), "u1", "u2", 250, null, null, "t2");
    expect(await earningsOf(ctx, "u2")).toEqual({ available: 100, pending: 600, nextRelease: { points: 400, at: ctx.now + 14 * DAY } });
    expect(await earningsOf(at(ctx.now + 14 * DAY), "u2")).toEqual({ available: 500, pending: 200, nextRelease: { points: 200, at: ctx.now + 15 * DAY } });
    expect((await earningsOf(at(ctx.now + 15 * DAY), "u2")).available).toBe(700);
  });

  it("holds longer for young accounts and payees never paid out, a Character by its owner", async () => {
    expect(await holdFor(ctx, "nobody")).toEqual({ days: 30, reason: "new_account" });
    // u1 was created at 0, 1000 days ago, but has no completed payout yet
    expect(await holdFor(ctx, "u1")).toEqual({ days: 30, reason: "first_payout" });
    core.raw.exec("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES ('young', 'human', 'young', 'Y', NULL, 990 * 86400000, 0), ('c1', 'character', 'c1', 'C1', 'young', 0, 0)");
    expect(await holdFor(ctx, "c1")).toEqual({ days: 30, reason: "new_account" });
    commerce.raw.exec("INSERT INTO payouts (id, account_id, requested_by, points, amount_minor, currency, status, created_at, updated_at) VALUES ('p1', 'u1', 'u1', 5000, 5000, 'USD', 'sent', 0, 0)");
    expect(await holdFor(ctx, "u1")).toEqual({ days: 14, reason: "established" });
    core.raw.exec("UPDATE accounts SET owner_id = 'u1' WHERE id = 'c1'");
    expect(await holdFor(ctx, "c1")).toEqual({ days: 14, reason: "established" });

    commerce.raw.exec("INSERT INTO points_balance (account_id, balance, earnings, updated_at) VALUES ('u1', 1000, 0, 0)");
    await tip(ctx, "u1", "young", 500, null, null, "t1");
    expect((await earningsOf(ctx, "young")).nextRelease).toEqual({ points: 400, at: ctx.now + 30 * DAY });
  });
});

describe("clawbacks", () => {
  const ledgerOf = (id: string, reason: string) => commerce.raw.prepare("SELECT delta FROM points_ledger WHERE account_id = ? AND reason = ? ORDER BY id").all(id, reason).map((r) => (r as { delta: number }).delta);
  const topUp = async (c: Ctx = ctx) => {
    const { orderId } = await createOrder(c, "u1", { kind: "points", sku: "p500" }, opts);
    await applyPaymentEvent(c, "sandbox", paid(orderId, 499));
    return orderId;
  };
  const event = (orderId: string, status: "refunded" | "disputed" | "dispute_lost" | "dispute_won", eventId = `${status}_${orderId}`) => ({ ...paid(orderId, 499, eventId), status });

  beforeEach(() => {
    core.raw.exec("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('u2', 'human', 'u2', 'U2', 0, 0), ('u3', 'human', 'u3', 'U3', 0, 0)");
  });

  it("takes back what a refunded top-up paid out, newest transfer first, from pending earnings first", async () => {
    commerce.raw.exec("INSERT INTO points_balance (account_id, balance, earnings, updated_at) VALUES ('u3', 0, 1000, 0)");
    const order = await topUp();
    await tip(ctx, "u1", "u2", 100, null, null, "t1");
    // u3's earlier earnings are withdrawable; the new tip is held (30 days: neither payee was ever paid out)
    await tip(at(ctx.now + 31 * DAY), "u1", "u3", 300, null, null, "t2");
    await applyPaymentEvent(at(ctx.now + 32 * DAY), "sandbox", event(order, "refunded"));
    await applyPaymentEvent(at(ctx.now + 32 * DAY), "sandbox", event(order, "refunded", "again"));
    // 100 unspent points come back from u1; the other 400 from the payees: u3's 300 tip (240 net), then u2's 100 tip (80 net)
    expect((await balance(ctx, "u1")).balance).toBe(0);
    expect(ledgerOf("u3", "clawback")).toEqual([-240]);
    expect(ledgerOf("u2", "clawback")).toEqual([-80]);
    const later = at(ctx.now + 32 * DAY);
    expect(await earningsOf(later, "u3")).toMatchObject({ available: 1000, pending: 0 });
    // u2's tip was released already: it comes out of withdrawable earnings
    expect(await earningsOf(later, "u2")).toMatchObject({ available: 0, pending: 0 });
    expect(orderStatus(order)).toBe("refunded");
    expect(jobs.filter((j) => j.type === "notify" && j.kind === "earnings_clawback").map((j) => (j as { accountId: string }).accountId).sort()).toEqual(["u2", "u3"]);
  });

  it("leaves a negative balance that blocks payouts until covered", async () => {
    const order = await topUp();
    await tip(ctx, "u1", "u2", 500, null, null, "t1");
    const later = at(ctx.now + 40 * DAY);
    commerce.raw.exec("UPDATE points_balance SET earnings = earnings - 300 WHERE account_id = 'u2'"); // 300 already withdrawn
    await applyPaymentEvent(later, "sandbox", event(order, "refunded"));
    expect(await earningsOf(later, "u2")).toMatchObject({ available: -300, pending: 0 });
    await setPayoutMethod(later, "u2", { network: "base", token: "USDC", address: EVM });
    // Later earnings cover the debt first: 4800 net minus 300 leaves 4500 withdrawable
    commerce.raw.exec("INSERT INTO points_balance (account_id, balance, earnings, updated_at) VALUES ('u3', 6000, 0, 0)");
    await tip(later, "u3", "u2", 6000, null, null, "t2");
    const released = at(later.now + 30 * DAY);
    expect((await earningsOf(released, "u2")).available).toBe(4500);
    await expect(requestPayout(released, "u2", "u2", 5000, "p")).rejects.toMatchObject({ code: "payment_required" });
  });

  it("a dispute claws back like a refund; a lost one restricts the payer", async () => {
    const order = await topUp();
    await tip(ctx, "u1", "u2", 500, null, null, "t1");
    await applyPaymentEvent(ctx, "sandbox", event(order, "disputed"));
    expect(orderStatus(order)).toBe("disputed");
    expect(ledgerOf("u2", "clawback")).toEqual([-400]);
    expect(await earningsOf(ctx, "u2")).toMatchObject({ available: 0, pending: 0 });
    await applyPaymentEvent(ctx, "sandbox", event(order, "dispute_lost"));
    expect(ledgerOf("u2", "clawback")).toEqual([-400]);
    const acct = core.raw.prepare("SELECT restricted_until FROM accounts WHERE id = 'u1'").get() as { restricted_until: number | null };
    expect(acct.restricted_until).toBeGreaterThan(ctx.now);
    // A refund after the dispute changes nothing
    await applyPaymentEvent(ctx, "sandbox", event(order, "refunded"));
    expect(orderStatus(order)).toBe("disputed");
  });

  it("a won dispute gives back the payer's points and the payees' earnings, once", async () => {
    const order = await topUp();
    await tip(ctx, "u1", "u2", 300, null, null, "t1");
    await applyPaymentEvent(ctx, "sandbox", event(order, "disputed"));
    expect((await balance(ctx, "u1")).balance).toBe(0);
    expect(await earningsOf(ctx, "u2")).toMatchObject({ available: 0, pending: 0 });
    const later = at(ctx.now + DAY);
    await applyPaymentEvent(later, "sandbox", event(order, "dispute_won"));
    await applyPaymentEvent(later, "sandbox", event(order, "dispute_won", "again"));
    expect(orderStatus(order)).toBe("paid");
    expect((await balance(ctx, "u1")).balance).toBe(200);
    expect(ledgerOf("u2", "clawback")).toEqual([-240, 240]);
    // Back as withdrawable earnings
    expect(await earningsOf(later, "u2")).toMatchObject({ available: 240, pending: 0 });
    expect(jobs.filter((j) => j.type === "notify" && j.kind === "earnings_restored").map((j) => (j as { accountId: string }).accountId)).toEqual(["u2"]);
    // A refund afterwards revokes the order afresh
    await applyPaymentEvent(at(later.now + DAY), "sandbox", event(order, "refunded"));
    expect(orderStatus(order)).toBe("refunded");
    expect((await balance(ctx, "u1")).balance).toBe(0);
    expect(ledgerOf("u2", "clawback")).toEqual([-240, 240, -240]);
  });

  it("a won dispute lifts a chargeback restriction of the same order", async () => {
    const order = await topUp();
    await applyPaymentEvent(ctx, "sandbox", event(order, "dispute_lost"));
    expect(core.raw.prepare("SELECT restricted_until FROM accounts WHERE id = 'u1'").get()).toMatchObject({ restricted_until: expect.any(Number) });
    await applyPaymentEvent(ctx, "sandbox", event(order, "dispute_won"));
    expect(core.raw.prepare("SELECT restricted_until FROM accounts WHERE id = 'u1'").get()).toEqual({ restricted_until: null });
    expect(core.raw.prepare("SELECT reversed_at FROM account_penalties WHERE account_id = 'u1' AND reason = 'chargeback'").get()).toEqual({ reversed_at: ctx.now });
    expect(jobs).toContainEqual(expect.objectContaining({ kind: "penalty_lift", accountId: "u1" }));
  });

  it("does not take one transfer back twice for two refunded orders", async () => {
    const a = await topUp();
    const b = await topUp();
    await tip(ctx, "u1", "u2", 1000, null, null, "t1");
    await applyPaymentEvent(ctx, "sandbox", event(a, "refunded"));
    await applyPaymentEvent(ctx, "sandbox", event(b, "refunded"));
    expect(ledgerOf("u2", "clawback")).toEqual([-400, -400]);
    expect(await earningsOf(ctx, "u2")).toMatchObject({ available: 0, pending: 0 });
  });

  it("takes back the grant points a refunded period spent", async () => {
    const { orderId } = await prepaidOrder(ctx, "basic_month");
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 299));
    await tip(ctx, "u1", "u2", 200, null, null, "t1");
    await applyPaymentEvent(ctx, "sandbox", { ...paid(orderId, 299, "r1"), status: "refunded" });
    expect(ledgerOf("u2", "clawback")).toEqual([-160]);
    expect((await balance(ctx, "u1")).balance).toBe(0);
  });
});

describe("transfer", () => {
  it("a replayed request succeeds even after the balance dropped", async () => {
    commerce.raw.exec("INSERT INTO points_balance (account_id, balance, earnings, updated_at) VALUES ('u1', 100, 0, 0)");
    const input = { payerId: "u1", payeeId: "u2", points: 60, paidReason: "tip_sent" as const, earnedReason: "tip_received" as const, ref: { type: "tip", id: "t1" }, idemKey: "tip1" };
    await transfer(ctx, input);
    await expect(transfer(ctx, input)).resolves.toEqual({ fee: 12, net: 48, replayed: true });
    expect(await balance(ctx, "u1")).toMatchObject({ balance: 40, earnings: 0, granted: 0, nextExpiry: null });
    expect(await balance(ctx, "u2")).toMatchObject({ earnings: 0, pending: 48 });
  });
});

describe("granted points", () => {
  const buy = async (c: Ctx, item: { kind: "points"; sku: string } | { kind: "subscription"; planId: string }, price: number) => {
    const { orderId } = item.kind === "subscription" ? await prepaidOrder(c, item.planId) : await createOrder(c, "u1", item, opts);
    await applyPaymentEvent(c, "sandbox", paid(orderId, price));
    return orderId;
  };

  it("expire at the end of their 30-day window and only what is left of them", async () => {
    await buy(ctx, { kind: "points", sku: "p500" }, 499);
    await buy(ctx, { kind: "subscription", planId: "basic_month" }, 299);
    expect(await balance(ctx, "u1")).toMatchObject({ balance: 800, earnings: 0, granted: 300, nextExpiry: { points: 300, at: ctx.now + 30 * DAY } });
    await spend(ctx, "u1", 100, "boost", { type: "post", id: "p1" }, "b1");
    expect(await balance(ctx, "u1")).toMatchObject({ balance: 700, granted: 200 });
    await subscriptionTick(at(ctx.now + 30 * DAY - 1));
    expect((await balance(ctx, "u1")).granted).toBe(200);
    await subscriptionTick(at(ctx.now + 30 * DAY));
    await subscriptionTick(at(ctx.now + 30 * DAY));
    expect(await balance(ctx, "u1")).toMatchObject({ balance: 500, earnings: 0, granted: 0, nextExpiry: null });
    expect(ledger("grant_expired")).toEqual([-200]);
  });

  it("are spent first, earliest expiry first, by spend and by transfer", async () => {
    await buy(ctx, { kind: "points", sku: "p500" }, 499);
    await buy(ctx, { kind: "subscription", planId: "basic_month" }, 299);
    // An upgrade 10 days later starts now and grants with a later expiry
    const later = at(ctx.now + 10 * DAY);
    await buy(later, { kind: "subscription", planId: "blue_month" }, 799);
    expect(await balance(later, "u1")).toMatchObject({ balance: 1800, granted: 1300, nextExpiry: { points: 300, at: ctx.now + 30 * DAY } });
    await spend(later, "u1", 200, "boost", { type: "post", id: "p1" }, "b1");
    expect(await balance(later, "u1")).toMatchObject({ granted: 1100, nextExpiry: { points: 100 } });
    await transfer(later, { payerId: "u1", payeeId: "u2", points: 600, paidReason: "tip_sent", earnedReason: "tip_received", ref: { type: "tip", id: "t1" }, idemKey: "t1" });
    expect(await balance(later, "u1")).toMatchObject({ balance: 1000, granted: 500, nextExpiry: { points: 500, at: later.now + 30 * DAY } });
    // Past the granted part, bought points pay; nothing is left to expire
    await spend(later, "u1", 700, "boost", { type: "post", id: "p2" }, "b2");
    expect(await balance(later, "u1")).toMatchObject({ balance: 300, granted: 0 });
    await subscriptionTick(at(ctx.now + 41 * DAY));
    expect((await balance(ctx, "u1")).balance).toBe(300);
  });

  it("a failed or replayed debit consumes no grant", async () => {
    await buy(ctx, { kind: "subscription", planId: "basic_month" }, 299);
    await spend(ctx, "u1", 100, "boost", { type: "post", id: "p1" }, "b1");
    await expect(spend(ctx, "u1", 100, "boost", { type: "post", id: "p1" }, "b1")).rejects.toThrow();
    await expect(spend(ctx, "u1", 1000, "boost", { type: "post", id: "p2" }, "b2")).rejects.toMatchObject({ code: "payment_required" });
    expect(await balance(ctx, "u1")).toMatchObject({ balance: 200, granted: 200 });
  });

  it("a refunded top-up never takes granted points", async () => {
    const topup = await buy(ctx, { kind: "points", sku: "p500" }, 499);
    commerce.raw.exec("UPDATE points_balance SET balance = 200 WHERE account_id = 'u1'");
    await buy(ctx, { kind: "subscription", planId: "basic_month" }, 299);
    await applyPaymentEvent(ctx, "sandbox", { ...paid(topup, 499, "r1"), status: "refunded" });
    expect(await balance(ctx, "u1")).toMatchObject({ balance: 300, granted: 300 });
  });

  it("a refunded period takes back what is left of its grant", async () => {
    const sub = await buy(ctx, { kind: "subscription", planId: "blue_month" }, 799);
    await spend(ctx, "u1", 400, "boost", { type: "post", id: "p1" }, "b1");
    await applyPaymentEvent(at(ctx.now + DAY), "sandbox", { ...paid(sub, 799, "r1"), status: "refunded" });
    expect(await balance(ctx, "u1")).toMatchObject({ balance: 0, earnings: 0, granted: 0, nextExpiry: null });
    expect(ledger("grant_expired")).toEqual([-600]);
  });
});

describe("admin refunds", () => {
  it("refunds through the provider once and revokes the order", async () => {
    const { orderId } = await createOrder(ctx, "u1", { kind: "points", sku: "p500" }, opts);
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 499));
    await requestRefund(ctx, orderId);
    expect(jobs).toEqual([{ type: "order.refund", orderId }]);
    await processRefund(ctx, orderId);
    await processRefund(ctx, orderId);
    expect(orderStatus(orderId)).toBe("refunded");
    expect((await balance(ctx, "u1")).balance).toBe(0);
    expect(ledger("refund")).toEqual([-500]);
    // Retried admin action: no new job
    await requestRefund(ctx, orderId);
    expect(jobs).toHaveLength(1);
  });

  it("refuses orders that were never paid and unknown orders", async () => {
    const { orderId } = await createOrder(ctx, "u1", { kind: "points", sku: "p500" }, opts);
    await expect(requestRefund(ctx, orderId)).rejects.toMatchObject({ code: "conflict" });
    await expect(requestRefund(ctx, "nope")).rejects.toMatchObject({ code: "not_found" });
    expect(jobs).toEqual([]);
  });
});

describe("chat limit", () => {
  it("follows the sender's current tier; Blue and gold check are unlimited", async () => {
    expect((await entitlementsOf(ctx, "u1"))?.chatPerDay).toBe(50);
    const { orderId } = await prepaidOrder(ctx, "basic_month");
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 299));
    expect((await entitlementsOf(ctx, "u1"))?.chatPerDay).toBe(300);
    core.raw.exec("UPDATE accounts SET verified = 'gold' WHERE id = 'u1'");
    expect((await entitlementsOf(ctx, "u1"))?.chatPerDay).toBeNull();
  });
});

describe("free tier monthly points", () => {
  // 1_000 days after the epoch is 1972-09-27; the month ends 1972-10-01
  const monthEnd = Date.UTC(1972, 9, 1);

  it("grants once per calendar month and expires the rest at month end", async () => {
    await grantFreeMonthly(ctx, "u1");
    await grantFreeMonthly(at(ctx.now + 1000), "u1");
    const b = await balance(ctx, "u1");
    expect(b.balance).toBe(50);
    expect(b.nextExpiry).toEqual({ points: 50, at: monthEnd });
    await spend(ctx, "u1", 20, "boost", { type: "post", id: "p1" }, "spend-1");

    await subscriptionTick(at(monthEnd));
    expect((await balance(at(monthEnd), "u1")).balance).toBe(0);
    expect(ledger("grant_expired")).toEqual([-30]);

    await grantFreeMonthly(at(monthEnd + DAY), "u1");
    expect((await balance(at(monthEnd + DAY), "u1")).balance).toBe(50);
    expect(ledger("subscription_grant")).toEqual([50, 50]);
  });

  it("skips accounts with a running paid period", async () => {
    const { orderId } = await prepaidOrder(ctx, "basic_month");
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 299));
    await grantFreeMonthly(ctx, "u1");
    expect((await balance(ctx, "u1")).balance).toBe(300);
  });
});
