import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { sandboxPaymentProvider, type Job } from "@app/core";
import { beforeEach, describe, expect, it } from "vitest";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import { applyPaymentEvent, balance, createOrder, processPayout, requestPayout, reviewPayout, refreshPayoutMethod, settlePayout, startPayoutSetup, subscriptionTick, subscriptionsOf, transfer } from "./index.ts";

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

    // 31 days on: second basic period and the blue year's second month both grant
    await subscriptionTick(at(ctx.now + 31 * DAY));
    expect((await balance(ctx, "u1")).balance).toBe(300 + 1000 + 300 + 1000);
    await subscriptionTick(at(ctx.now + 31 * DAY));
    expect((await balance(ctx, "u1")).balance).toBe(2600);

    await subscriptionTick(at(ctx.now + 366 * DAY));
    expect(tier()).toBe(0);
    expect(verified()).toBe(null);
  });

  it("a yearly plan grants twelve times", async () => {
    const { orderId } = await createOrder(ctx, "u1", { kind: "subscription", planId: "blue_year" }, opts);
    await applyPaymentEvent(ctx, "sandbox", paid(orderId, 7999));
    for (let day = 1; day < 365; day++) await subscriptionTick(at(ctx.now + day * DAY));
    expect((await balance(ctx, "u1")).balance).toBe(12 * 1000);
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
    await expect(transfer(ctx, input)).resolves.toEqual({ fee: 12, net: 48 });
    expect(await balance(ctx, "u1")).toEqual({ balance: 40, earnings: 0 });
    expect((await balance(ctx, "u2")).earnings).toBe(48);
  });
});
