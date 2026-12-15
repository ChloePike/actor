import type { ModelCall } from "@app/model";
import { describe, expect, it } from "vitest";
import { newId } from "@app/core";
import { testCtx, testEnv } from "../testing/index.ts";
import { callCostMicros, checkBudgets, costReport, dashboard, dayStart, exportCsv, flushUsage, recordActive, rollup } from "./index.ts";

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
    const today = new Date(T0).toISOString().slice(0, 10);
    const report = await costReport(ctx, today, today);
    expect(report.byRoute).toEqual([{ purpose: "reply", model: "m", calls: 4, failures: 1, inputTokens: 30, outputTokens: 30, cost: 130 }]);
    expect(report.topCharacters.map((c) => [c.character.id, c.cost])).toEqual([["c1", 70], ["c2", 60]]);

    // Chat photos: two from the library, one generated and sent, one generation that failed
    const send = env.core.prepare("INSERT INTO character_asset_sends (user_id, asset_id, created_at) VALUES (?, ?, ?)");
    for (const [u, a] of [["u1", "a1"], ["u2", "a1"], ["u1", "g1"]]) send.run(u!, a!, T0);
    const gen = env.core.prepare("INSERT INTO chat_asset_generations (id, user_id, character_id, conversation_id, price, status, created_at) VALUES (?, 'u1', 'c1', 'dm', 0, ?, ?)");
    gen.run(newId(T0), "sent", T0);
    gen.run(newId(T0 + 1), "failed", T0);
    expect((await costReport(ctx, today, today)).assets).toEqual({ sent: 3, generated: 1, requests: 4 });

    const first = await checkBudgets(ctx);
    expect(first.map((a) => [a.scope, a.character?.id ?? null]).sort()).toEqual([["character", "c1"], ["character", "c2"], ["total", null]]);
    expect(await checkBudgets(ctx)).toEqual([]);
  });

  it("pauses a Character's production over its budget when auto-pause is on", async () => {
    const env = testEnv({ "ai.budget": { dailyUsd: 0, perCharacterDailyUsd: 0.5, autoPause: true } });
    env.core.prepare("INSERT INTO accounts (id, kind, username, status, created_at, updated_at) VALUES ('c1', 'character', 'cone', 'active', 0, 0)").run();
    env.core.prepare("INSERT INTO characters (account_id, created_at, updated_at) VALUES ('c1', 0, 0)").run();
    const ctx = testCtx(env, null, T0);
    await flushUsage(ctx, [{ call: call({ usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.9 } }), characterId: "c1", at: T0 }]);
    await checkBudgets(ctx);
    expect(env.core.prepare("SELECT production_paused_at FROM characters WHERE account_id = 'c1'").get()).toEqual({ production_paused_at: T0 });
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
    const post = env.content.prepare("INSERT INTO posts (id, author_id, posted_by, kind, text, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'x', 'published', 0, 0)");
    const id = (n: number) => T0.toString(36).padStart(10, "0") + String(n).padStart(10, "0");
    post.run(id(1), "h1", null, "post");
    post.run(id(2), "c1", null, "post");
    post.run(id(3), "c1", "h2", "post");
    post.run(id(4), "c1", "h2", "reply");
    const ctx = testCtx(env, null, T0 + DAY);
    await rollup(ctx, "2026-12-10");
    await rollup(ctx, "2026-12-11");
    // Retention shows once the following day is over
    expect((await dashboard(ctx, "2026-12-10", "2026-12-10")).days[0]!.retainedD1).toBeNull();
    const view = await dashboard(testCtx(env, null, T0 + 2 * DAY), "2026-12-10", "2026-12-11");
    const [d0, d1] = view.days;
    expect(d0).toMatchObject({ day: "2026-12-10", signups: 2, dau: 2, wau: 2, retainedD1: 0.5, posts: { human: 1, character: 2, operator: 1 }, replies: { human: 0, character: 1, operator: 1 } });
    expect(d1).toMatchObject({ day: "2026-12-11", signups: 0, dau: 1, wau: 2 });
    expect(dayStart("2026-12-10")).toBe(Date.parse("2026-12-10T00:00:00Z"));
  });
});

describe("CSV export", () => {
  const collect = async (gen: AsyncGenerator<string>) => {
    let out = "";
    for await (const chunk of gen) out += chunk;
    return out;
  };

  it("pages through stats_daily in key order within the range", async () => {
    const env = testEnv();
    const add = env.core.prepare("INSERT INTO stats_daily (day, metric, value) VALUES (?, ?, ?)");
    for (let i = 0; i < 1200; i++) add.run(`2026-12-${String(10 + (i % 3)).padStart(2, "0")}`, `m${String(i).padStart(4, "0")}`, i);
    add.run("2026-12-13", "dau", 5);
    const lines = (await collect(exportCsv(testCtx(env, null, T0), "stats", "2026-12-10", "2026-12-12"))).split("\r\n").filter(Boolean);
    expect(lines[0]).toBe("day,metric,value");
    expect(lines.length).toBe(1201);
    expect(lines[1]).toBe("2026-12-10,m0000,0");
    expect(lines.at(-1)).toBe("2026-12-12,m1199,1199");
  });

  it("writes model and Character costs in USD", async () => {
    const env = testEnv();
    const ctx = testCtx(env, null, T0);
    env.core.prepare("INSERT INTO accounts (id, kind, username, status, created_at, updated_at) VALUES ('c1', 'character', 'cone', 'active', 0, 0)").run();
    await flushUsage(ctx, [{ call: call({ model: "a,b", usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.25 } }), characterId: "c1", at: T0 }]);
    expect(await collect(exportCsv(ctx, "model_usage", "2026-12-10", "2026-12-10"))).toBe(
      'day,purpose,model,calls,failures,input_tokens,output_tokens,cost_usd\r\n2026-12-10,reply,"a,b",1,0,10,5,0.250000\r\n',
    );
    expect(await collect(exportCsv(ctx, "character_cost", "2026-12-10", "2026-12-10"))).toBe("day,character_id,username,cost_usd\r\n2026-12-10,c1,cone,0.250000\r\n");
  });
});
