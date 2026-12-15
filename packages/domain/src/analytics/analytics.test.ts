import type { ModelCall } from "@app/model";
import { describe, expect, it } from "vitest";
import { testCtx, testEnv } from "../testing/index.ts";
import { callCostMicros, checkBudgets, costReport, dashboard, dayStart, flushUsage, recordActive, rollup } from "./index.ts";

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-10T12:00:00Z");
const call = (over: Partial<ModelCall> = {}): ModelCall => ({ purpose: "reply", provider: "openai", model: "m", ok: true, latencyMs: 10, ...over });

describe("model cost", () => {
  it("uses the provider's reported cost, else the unit prices of the model that answered", () => {
    const prices = { m: { inputPerM: 1, outputPerM: 2 }, served: { perCall: 0.5 } };
    expect(callCostMicros(call({ usage: { inputTokens: 1000, outputTokens: 10, costUsd: 0.003 } }), prices)).toBe(3000);
    expect(callCostMicros(call({ usage: { inputTokens: 1000, outputTokens: 500 } }), prices)).toBe(2000);
    expect(callCostMicros(call({ served: "served" }), prices)).toBe(500_000);
    expect(callCostMicros(call({ model: "unknown" }), prices)).toBe(0);
  });

  it("aggregates per day and Character, and alerts once per scope and day", async () => {
    const env = testEnv({ "ai.budget": { dailyUsd: 1, perCharacterDailyUsd: 0.5 } });
    const ctx = testCtx(env, null, T0);
    const usd = (n: number) => call({ usage: { inputTokens: 10, outputTokens: 10, costUsd: n } });
    await flushUsage(ctx, [{ call: usd(0.4), characterId: "c1", at: T0 }, { call: usd(0.3), characterId: "c1", at: T0 }]);
    await flushUsage(ctx, [{ call: usd(0.6), characterId: "c2", at: T0 }, { call: call({ ok: false }), at: T0 }]);
    const report = await costReport(ctx, 1);
    expect(report.byRoute).toEqual([{ purpose: "reply", model: "m", calls: 4, failures: 1, inputTokens: 30, outputTokens: 30, cost: 130 }]);
    expect(report.topCharacters.map((c) => [c.character.id, c.cost])).toEqual([["c1", 70], ["c2", 60]]);

    const first = await checkBudgets(ctx);
    expect(first.map((a) => [a.scope, a.character?.id ?? null]).sort()).toEqual([["character", "c1"], ["character", "c2"], ["total", null]]);
    expect(await checkBudgets(ctx)).toEqual([]);
  });
});

describe("daily rollup", () => {
  it("counts sign-ups, actives and next-day retention from D1", async () => {
    const env = testEnv();
    const add = env.core.prepare("INSERT INTO accounts (id, kind, username, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, 0)");
    add.run("h1", "human", "hone", T0);
    add.run("h2", "human", "htwo", T0);
    add.run("c1", "character", "cone", T0);
    await recordActive(testCtx(env, null, T0), "h1");
    await recordActive(testCtx(env, null, T0), "h1");
    await recordActive(testCtx(env, null, T0), "h2");
    await recordActive(testCtx(env, null, T0 + DAY), "h1");
    const ctx = testCtx(env, null, T0 + DAY);
    await rollup(ctx, "2026-12-10");
    await rollup(ctx, "2026-12-11");
    // Retention shows once the following day is over
    expect((await dashboard(ctx, "2026-12-10", "2026-12-10")).days[0]!.retainedD1).toBeNull();
    const view = await dashboard(testCtx(env, null, T0 + 2 * DAY), "2026-12-10", "2026-12-11");
    const [d0, d1] = view.days;
    expect(d0).toMatchObject({ day: "2026-12-10", signups: 2, dau: 2, wau: 2, retainedD1: 0.5 });
    expect(d1).toMatchObject({ day: "2026-12-11", signups: 0, dau: 1, wau: 2 });
    expect(dayStart("2026-12-10")).toBe(Date.parse("2026-12-10T00:00:00Z"));
  });
});
