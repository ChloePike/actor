import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { sandboxPaymentProvider, type Job } from "@app/core";
import { beforeEach, describe, expect, it } from "vitest";
import { CONFIG_DEFAULTS, entitlementsOf } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import { applyPaymentEvent, balance, createOrder, grantFreeMonthly, processPayout, processRefund, requestPayout, requestRefund, reviewPayout, refreshPayoutMethod, settlePayout, spend, startPayoutSetup, subscriptionTick, subscriptionsOf, transfer } from "./index.ts";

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
    log: { debug() {}, info() {}, warn() {}, error() {}, child() { return this; } },
    now: 1_000 * DAY,
    viewer: null,
  } as unknown as Ctx;
});

const tier = () => (core.raw.prepare("SELECT tier FROM accounts WHERE id = 'u1'").get() as { tier: number }).tier;
const verified = () => (core.raw.prepare("SELECT verified FROM accounts WHERE id = 'u1'").get() as { verified: string | null }).verified;
const orderStatus = (id: string) => (commerce.raw.prepare("SELECT status FROM orders WHERE id = ?").get(id) as { status: string }).status;
const ledger = (reason: string) => commerce.raw.prepare("SELECT delta FROM points_ledger WHERE account_id = 'u1' AND reason = ? ORDER BY id").all(reason).map((r) => (r as { delta: number }).delta);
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
      const { orderId } = await createOrder(c, "u1", { kind: "subscription", planId }, opts);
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
    const { orderId } = await createOrder(ctx, "u1", { kind: "subscription", planId: "blue_year" }, opts);
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 7999));
    for (let day = 1; day < 365; day++) await subscriptionTick(at(ctx.now + day * DAY));
    expect(ledger("subscription_grant")).toEqual(Array(12).fill(1000));
    // The last grant covers the 5 days left after the twelfth 30-day window and expires with the period
    expect(await balance(at(ctx.now + 364 * DAY), "u1")).toMatchObject({ balance: 1000, granted: 1000, nextExpiry: { points: 1000, at: ctx.now + 365 * DAY } });
    await subscriptionTick(at(ctx.now + 365 * DAY));
    expect((await balance(ctx, "u1")).balance).toBe(0);
  });

  it("a refunded period pulls the queued one forward", async () => {
    const first = await createOrder(ctx, "u1", { kind: "subscription", planId: "basic_month" }, opts);
    await applyPaymentEvent(ctx, "sandbox", paid(first.orderId, 299));
    const second = await createOrder(ctx, "u1", { kind: "subscription", planId: "basic_month" }, opts);
    await applyPaymentEvent(ctx, "sandbox", paid(second.orderId, 299));
    const later = at(ctx.now + 10 * DAY);
    await applyPaymentEvent(later, "sandbox", { ...paid(first.orderId, 299, "r1"), status: "refunded" });
    const subs = await subscriptionsOf(later, "u1");
    expect(subs.map((s) => [s.start - later.now, s.end - later.now])).toEqual([[0, 30 * DAY]]);
    expect(tier()).toBe(1);
  });

  it("matches the currency regardless of case", async () => {
    commerce.raw.exec("UPDATE plans SET currency = 'usd' WHERE id = 'basic_month'");
    const { orderId } = await createOrder(ctx, "u1", { kind: "subscription", planId: "basic_month" }, opts);
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 299));
    expect(orderStatus(orderId)).toBe("paid");
  });

  it("never touches a gold check", async () => {
    core.raw.exec("UPDATE accounts SET verified = 'gold' WHERE id = 'u1'");
    const { orderId } = await createOrder(ctx, "u1", { kind: "subscription", planId: "blue_month" }, opts);
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 799));
    expect([tier(), verified()]).toEqual([2, "gold"]);
    await subscriptionTick(at(ctx.now + 31 * DAY));
    expect([tier(), verified()]).toEqual([0, "gold"]);
  });
});

describe("payouts", () => {
  beforeEach(async () => {
    commerce.raw.exec("INSERT INTO points_balance (account_id, balance, earnings, updated_at) VALUES ('u1', 0, 8000, 0)");
    await startPayoutSetup(ctx, "u1", "https://app.test/wallet?setup=1");
    await refreshPayoutMethod(ctx, "u1");
  });

  it("debits earnings on request and pays after approval", async () => {
    const id = await requestPayout(ctx, "u1", 5000, "k1");
    expect(await requestPayout(ctx, "u1", 5000, "k1")).toBe(id);
    expect((await balance(ctx, "u1")).earnings).toBe(3000);
    await reviewPayout(ctx, id, true, null);
    expect(jobs).toEqual([{ type: "payout.process", payoutId: id }]);
    await processPayout(ctx, id);
    const row = commerce.raw.prepare("SELECT status, amount_minor, destination_ref FROM payouts WHERE id = ?").get(id);
    expect(row).toEqual({ status: "paid", amount_minor: 5000, destination_ref: "sbx_dest_u1" });
  });

  it("refuses until the payout method is ready", async () => {
    commerce.raw.exec("UPDATE payout_methods SET ready = 0");
    await expect(requestPayout(ctx, "u1", 5000, "k0")).rejects.toMatchObject({ code: "bad_request" });
  });

  it("refuses below the minimum or above earnings", async () => {
    await expect(requestPayout(ctx, "u1", 100, "k2")).rejects.toMatchObject({ code: "bad_request" });
    await expect(requestPayout(ctx, "u1", 9000, "k3")).rejects.toMatchObject({ code: "payment_required" });
    expect((await balance(ctx, "u1")).earnings).toBe(8000);
  });

  it("returns the points when rejected or when the transfer fails", async () => {
    const a = await requestPayout(ctx, "u1", 5000, "a");
    await reviewPayout(ctx, a, false, "bad details");
    await reviewPayout(ctx, a, false, "bad details");
    expect((await balance(ctx, "u1")).earnings).toBe(8000);

    const b = await requestPayout(ctx, "u1", 6000, "b");
    await reviewPayout(ctx, b, true, null);
    await settlePayout(ctx, b, "failed");
    await settlePayout(ctx, b, "failed");
    expect((await balance(ctx, "u1")).earnings).toBe(8000);
  });
});

describe("transfer", () => {
  it("a replayed request succeeds even after the balance dropped", async () => {
    commerce.raw.exec("INSERT INTO points_balance (account_id, balance, earnings, updated_at) VALUES ('u1', 100, 0, 0)");
    const input = { payerId: "u1", payeeId: "u2", points: 60, paidReason: "tip_sent" as const, earnedReason: "tip_received" as const, ref: { type: "tip", id: "t1" }, idemKey: "tip1" };
    await transfer(ctx, input);
    await expect(transfer(ctx, input)).resolves.toEqual({ fee: 12, net: 48, replayed: true });
    expect(await balance(ctx, "u1")).toEqual({ balance: 40, earnings: 0, granted: 0, nextExpiry: null });
    expect((await balance(ctx, "u2")).earnings).toBe(48);
  });
});

describe("granted points", () => {
  const buy = async (c: Ctx, item: { kind: "points"; sku: string } | { kind: "subscription"; planId: string }, price: number) => {
    const { orderId } = await createOrder(c, "u1", item, opts);
    await applyPaymentEvent(c, "sandbox", paid(orderId, price));
    return orderId;
  };

  it("expire at the end of their 30-day window and only what is left of them", async () => {
    await buy(ctx, { kind: "points", sku: "p500" }, 499);
    await buy(ctx, { kind: "subscription", planId: "basic_month" }, 299);
    expect(await balance(ctx, "u1")).toEqual({ balance: 800, earnings: 0, granted: 300, nextExpiry: { points: 300, at: ctx.now + 30 * DAY } });
    await spend(ctx, "u1", 100, "boost", { type: "post", id: "p1" }, "b1");
    expect(await balance(ctx, "u1")).toMatchObject({ balance: 700, granted: 200 });
    await subscriptionTick(at(ctx.now + 30 * DAY - 1));
    expect((await balance(ctx, "u1")).granted).toBe(200);
    await subscriptionTick(at(ctx.now + 30 * DAY));
    await subscriptionTick(at(ctx.now + 30 * DAY));
    expect(await balance(ctx, "u1")).toEqual({ balance: 500, earnings: 0, granted: 0, nextExpiry: null });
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
    expect(await balance(ctx, "u1")).toEqual({ balance: 0, earnings: 0, granted: 0, nextExpiry: null });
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
    const { orderId } = await createOrder(ctx, "u1", { kind: "subscription", planId: "basic_month" }, opts);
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
    const { orderId } = await createOrder(ctx, "u1", { kind: "subscription", planId: "basic_month" }, opts);
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 299));
    await grantFreeMonthly(ctx, "u1");
    expect((await balance(ctx, "u1")).balance).toBe(300);
  });
});
