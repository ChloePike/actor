import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { cutPct, earningsSummary, ledgerCsv, messageLedger, payoutQuote, setCutOverride, tip, transfer } from "./index.ts";

let env: TestEnv;
const ctx = (): Ctx => testCtx(env, null, 1_800_000_000_000);
const earnings = (id: string) => (env.commerce.prepare("SELECT earnings FROM points_balance WHERE account_id = ?").get(id) as { earnings: number } | undefined)?.earnings ?? 0;

beforeEach(() => {
  env = testEnv({ "commerce.cuts": { tip: 20, message: 30, drama: 25 }, "commerce.gold_cuts": { tip: 5, message: 5, drama: 5 }, "payout.fee_pct": 2 });
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, verified, created_at, updated_at) VALUES (?, 'human', ?, ?, 0, 0)");
  add.run("fan", "fan", null);
  add.run("plain", "plain", null);
  add.run("gold", "gold", "gold");
  env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES ('fan', 10000, 0)").run();
});

describe("platform cuts", () => {
  it("uses the category default, the gold check rate, then a per-account override", async () => {
    await tip(ctx(), "fan", "plain", 100, null, null, "t1");
    expect(earnings("plain")).toBe(80);
    const msg = await transfer(ctx(), { payerId: "fan", payeeId: "plain", points: 100, paidReason: "message_sent", earnedReason: "message_received", ref: { type: "message", id: "m" }, idemKey: "m1" });
    expect(msg).toMatchObject({ fee: 30, net: 70 });
    await tip(ctx(), "fan", "gold", 100, null, null, "t2");
    expect(earnings("gold")).toBe(95);

    await setCutOverride(ctx(), "admin", "gold", "tip", 0, "launch partner");
    await tip(ctx(), "fan", "gold", 100, null, null, "t3");
    expect(earnings("gold")).toBe(195);
    // Other categories keep the gold rate
    const unlock = await transfer(ctx(), { payerId: "fan", payeeId: "gold", points: 100, paidReason: "unlock_paid", earnedReason: "unlock_earned", ref: { type: "series", id: "s" }, idemKey: "u1" });
    expect(unlock.fee).toBe(5);
    // An override with an end date stops applying once it passes
    await setCutOverride(ctx(), "admin", "plain", "drama", 0, null, 1_800_000_000_000 + 1000);
    expect(await cutPct(ctx(), "plain", "drama")).toBe(0);
    expect(await cutPct(testCtx(env, null, 1_800_000_000_000 + 1000), "plain", "drama")).toBe(25);
    await setCutOverride(ctx(), "admin", "gold", "tip", null, null);
    await tip(ctx(), "fan", "gold", 100, null, null, "t4");
    expect(earnings("gold")).toBe(195 + 95 + 95);
  });

  it("applies the payout fee override to withdrawals", async () => {
    expect((await payoutQuote(ctx(), "plain", 10000)).feeMinor).toBe(200);
    await setCutOverride(ctx(), "admin", "plain", "payout", 0, null);
    expect((await payoutQuote(ctx(), "plain", 10000)).feeMinor).toBe(0);
  });

  it("sums earnings per kind with the platform cut, across the owner's Characters, in a time range", async () => {
    env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES ('char', 'character', 'char', 'Char', 'plain', 0, 0)").run();
    await tip(ctx(), "fan", "plain", 100, null, null, "t1");
    await transfer(ctx(), { payerId: "fan", payeeId: "char", points: 200, paidReason: "message_sent", earnedReason: "message_received", ref: { type: "message", id: "m" }, idemKey: "m1" });
    await tip(testCtx(env, null, 1_700_000_000_000), "fan", "plain", 100, null, null, "old");

    const s = await earningsSummary(ctx(), "plain", 1_799_000_000_000, 1_801_000_000_000);
    expect(s.items).toEqual([{ reason: "tip_received", points: 80, gross: 100 }, { reason: "message_received", points: 140, gross: 200 }]);
    expect(s).toMatchObject({ total: 220, gross: 300, fee: 80 });
    expect(s.accounts.map((a) => [a.accountId, a.points])).toEqual([["char", 140], ["plain", 80]]);
    expect((await earningsSummary(ctx(), "plain", 0, 1_801_000_000_000)).total).toBe(300);
  });
});

describe("paid message ledger", () => {
  it("lists paid messages with payer, fee and net, filtered by either side, and exports them", async () => {
    const at = (t: number): Ctx => testCtx(env, null, 1_800_000_000_000 + t);
    await transfer(at(0), { payerId: "fan", payeeId: "plain", points: 100, paidReason: "message_sent", earnedReason: "message_received", ref: { type: "message", id: "m1" }, idemKey: "m1" });
    await transfer(at(1000), { payerId: "fan", payeeId: "gold", points: 20, paidReason: "message_sent", earnedReason: "message_received", ref: { type: "message", id: "m2" }, idemKey: "m2" });
    await tip(at(2000), "fan", "plain", 50, null, null, "t1");
    const all = await messageLedger(at(3000), { days: 7 }, 1);
    expect(all.items).toEqual([{ id: expect.any(String), fromId: "fan", toId: "gold", points: 20, fee: 1, net: 19, createdAt: 1_800_000_001_000 }]);
    const rest = await messageLedger(at(3000), { days: 7, cursor: all.next! }, 10);
    expect(rest.items.map((r) => [r.toId, r.fee])).toEqual([["plain", 30]]);
    expect((await messageLedger(at(3000), { days: 7, accountId: "plain" }, 10)).items.map((r) => r.toId)).toEqual(["plain"]);
    expect((await messageLedger(at(3000), { days: 7, accountId: "fan" }, 10)).items.map((r) => r.toId)).toEqual(["gold", "plain"]);
    let csv = "";
    for await (const chunk of ledgerCsv(at(3000), "messages", { days: 7 }, 100)) csv += chunk;
    expect(csv.trim().split("\n")).toHaveLength(3);
  });
});
