import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { mine, series, shelf, unlock, upsertSeries, weeklyChart } from "./index.ts";

const NOW = Date.UTC(2027, 0, 20);
let env: TestEnv;
const as = (id: string | null, now = NOW): Ctx => testCtx(env, id ? { id, tier: 0 } : null, now);

async function make(title: string, genre: "suspense" | "romance", supportingCharacterIds: string[] = []) {
  return upsertSeries(as("op"), "op", { title, synopsis: "", leadCharacterId: "mira", supportingCharacterIds, nsfw: false, pricing: { mode: "free" }, genre });
}
const set = (id: string, cols: string) => env.content.prepare(`UPDATE series SET ${cols} WHERE id = ?`).run(id);
function episode(seriesId: string, id: string, idx: number) {
  env.content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, hls_key, status, created_at) VALUES (?, ?, ?, '', 'src', 'hls', 'published', 0)").run(id, seriesId, idx);
  env.content.prepare("UPDATE series SET episodes = episodes + 1 WHERE id = ?").run(seriesId);
}

beforeEach(() => {
  env = testEnv();
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("op", "human", "op", "Operator", null);
  add.run("mira", "character", "mira", "Mira", "op");
  add.run("noa", "character", "noa", "Noa", "op");
  add.run("fan", "human", "fan", "Fan", null);
});

describe("shelf genres and the weekly chart", () => {
  it("filters the shelf by genre and ranks the chart by this week's plays, paged by cursor", async () => {
    const a = await make("A", "suspense");
    const b = await make("B", "romance");
    const c = await make("C", "suspense");
    set(a, "score = 3, week_views = 10, views = 500");
    set(b, "score = 2, week_views = 40, views = 90");
    set(c, "score = 1, week_views = 0, views = 7");

    const suspense = await shelf(as("fan"), undefined, 10, "suspense");
    expect(suspense.items.map((s) => [s.title, s.genre, s.views])).toEqual([["A", "suspense", 500], ["C", "suspense", 7]]);
    expect((await shelf(as("fan"), undefined, 10)).items.map((s) => s.title)).toEqual(["A", "B", "C"]);

    const p1 = await weeklyChart(as("fan"), undefined, 1);
    expect(p1.items.map((s) => s.title)).toEqual(["B"]);
    const p2 = await weeklyChart(as("fan"), p1.next!, 1);
    expect(p2.items.map((s) => s.title)).toEqual(["A"]);
    // No plays this week, no place on the chart
    expect(p2.next).toBeNull();
  });
});

describe("series page", () => {
  it("lists the cast with the lead first, the creator, plays and followers, and where to continue", async () => {
    const id = await make("A", "suspense", ["noa"]);
    episode(id, "e1", 1);
    episode(id, "e2", 2);
    set(id, "views = 1200, followers = 4");
    const watched = new Map<string, number>();
    const ctx = as("fan");
    ctx.realtime.watching = { record: async () => {}, recent: async () => [], last: async (_a, s) => watched.get(s) ?? null };

    const d1 = await series(ctx, id);
    expect(d1!.cast.map((c) => [c.account.username, c.role])).toEqual([["mira", "lead"], ["noa", "supporting"]]);
    expect([d1!.owner.username, d1!.views, d1!.followers, d1!.resumeEpisode]).toEqual(["op", 1200, 4, null]);

    watched.set(id, 1);
    expect((await series(ctx, id))!.resumeEpisode).toBe(2);
    // The latest episode watched: resume there
    watched.set(id, 2);
    expect((await series(ctx, id))!.resumeEpisode).toBe(2);
  });
});

describe("studio list earnings", () => {
  it("sums this month's net unlock earnings per series", async () => {
    env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at) VALUES ('op', 'approved', 0)").run();
    const id = await upsertSeries(as("op"), "op", {
      title: "Paid",
      synopsis: "",
      leadCharacterId: "mira",
      supportingCharacterIds: ["noa"],
      nsfw: false,
      pricing: { mode: "per_episode", freeEpisodes: 0, pricePerEpisode: 30 },
    });
    episode(id, "p1", 1);
    env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES ('fan', 100, 0)").run();
    // Last month's unlock does not count
    await unlock(as("fan", Date.UTC(2026, 11, 31)), "fan", id, 1);
    env.commerce.prepare("UPDATE unlocks SET refunded_at = 1").run();
    await unlock(as("fan"), "fan", id, 1);
    const earned = (env.commerce.prepare("SELECT delta FROM points_ledger WHERE account_id = 'op' AND created_at >= ?").get(Date.UTC(2027, 0, 1)) as { delta: number }).delta;
    const row = (await mine(as("op"), "op", undefined, 10)).items.find((s) => s.id === id)!;
    expect(earned).toBeGreaterThan(0);
    expect([row.monthEarnings, row.supporting]).toEqual([earned, 1]);
  });
});
