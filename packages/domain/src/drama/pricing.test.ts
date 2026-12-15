import { beforeEach, describe, expect, it } from "vitest";
import { tip as tipAccount } from "../commerce/index.ts";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { adminList, feedByIds, mine, series, tip, unlock, updateSettings, upsertSeries, type Pricing } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
let seriesId: string;
const as = (id: string | null, now = NOW): Ctx => testCtx(env, id ? { id, tier: 0 } : null, now);
const balanceOf = (id: string) => (env.commerce.prepare("SELECT balance FROM points_balance WHERE account_id = ?").get(id) as { balance: number }).balance;
const fund = (id: string, n: number) => env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES (?, ?, 0)").run(id, n);
const setPricing = (p: Pricing) => env.content.prepare("UPDATE series SET pricing = ? WHERE id = ?").run(JSON.stringify(p), seriesId);

beforeEach(async () => {
  env = testEnv({ "commerce.platform_fee_pct": 20 });
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("op", "human", "op", "Operator", null);
  add.run("mira", "character", "mira", "Mira", "op");
  add.run("fan", "human", "fan", "Fan", null);
  add.run("other", "human", "other", "Other", null);
  env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at) VALUES ('op', 'approved', 0)").run();
  seriesId = await upsertSeries(as("op"), "op", {
    title: "Letters from the Pier",
    synopsis: "",
    leadCharacterId: "mira",
    supportingCharacterIds: [],
    nsfw: false,
    pricing: { mode: "per_episode", freeEpisodes: 1, pricePerEpisode: 30, freeForTippers: true },
  });
  const ep = env.content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, hls_key, status, created_at) VALUES (?, ?, ?, '', 'src', 'hls', 'published', 0)");
  ep.run("ep1", seriesId, 1);
  ep.run("ep2", seriesId, 2);
  env.content.prepare("UPDATE series SET episodes = 2 WHERE id = ?").run(seriesId);
  fund("fan", 100);
});

describe("free for people who tipped the creator", () => {
  it("keeps paid episodes locked until the viewer tips, then opens them without charging", async () => {
    const before = await series(as("fan"), seriesId);
    expect(before!.tipperFree).toBe(false);
    expect(before!.episodeList.map((e) => e.locked)).toEqual([false, true]);

    await tip(as("fan"), "fan", "ep1", 10, null, "t1");
    const after = await series(as("fan"), seriesId);
    expect(after!.tipperFree).toBe(true);
    expect(after!.episodeList.map((e) => [e.locked, e.hls])).toEqual([[false, "https://m.test/play/ep1"], [false, "https://m.test/play/ep2"]]);
    await unlock(as("fan"), "fan", seriesId, 2);
    expect(balanceOf("fan")).toBe(90);
    expect(env.commerce.prepare("SELECT COUNT(*) AS n FROM unlocks").get()).toEqual({ n: 0 });
    // Other viewers still pay.
    expect((await series(as("other"), seriesId))!.episodeList[1]!.locked).toBe(true);
  });

  it("counts a tip to the lead Character, with no time limit", async () => {
    await tipAccount(as("fan", NOW - 400 * 86_400_000), "fan", "mira", 5, null, null, "t2");
    expect((await series(as("fan"), seriesId))!.tipperFree).toBe(true);
  });

  it("applies to whole-series pricing and to the feed card", async () => {
    setPricing({ mode: "series_only", seriesPrice: 60, freeForTippers: true });
    expect((await feedByIds(as("fan"), [seriesId]))[0]!.episode.locked).toBe(true);
    await tipAccount(as("fan"), "fan", "op", 5, null, null, "t3");
    expect((await feedByIds(as("fan"), [seriesId]))[0]!.episode.locked).toBe(false);
    await unlock(as("fan"), "fan", seriesId, 1);
    expect(balanceOf("fan")).toBe(95);
  });

  it("does nothing when the option is off", async () => {
    setPricing({ mode: "per_episode", freeEpisodes: 1, pricePerEpisode: 30 });
    await tip(as("fan"), "fan", "ep1", 10, null, "t4");
    const d = await series(as("fan"), seriesId);
    expect(d!.tipperFree).toBe(false);
    expect(d!.episodeList[1]!.locked).toBe(true);
    await unlock(as("fan"), "fan", seriesId, 2);
    expect(balanceOf("fan")).toBe(60);
  });
});

describe("studio settings", () => {
  it("lets only the owner change pricing and cadence; paid pricing needs the creator program", async () => {
    await expect(updateSettings(as("fan"), "fan", seriesId, { cadence: "daily" })).rejects.toMatchObject({ code: "forbidden" });
    await updateSettings(as("op"), "op", seriesId, { cadence: "twice_weekly" });
    let d = await series(as(null), seriesId);
    expect(d!.cadence).toBe("twice_weekly");
    expect(d!.pricing).toEqual({ mode: "per_episode", freeEpisodes: 1, pricePerEpisode: 30, freeForTippers: true });

    await updateSettings(as("op"), "op", seriesId, { pricing: { mode: "free" } });
    d = await series(as(null), seriesId);
    expect([d!.pricing, d!.cadence]).toEqual([{ mode: "free" }, "twice_weekly"]);
    await updateSettings(as("op"), "op", seriesId, { cadence: null });
    expect((await series(as(null), seriesId))!.cadence).toBeNull();

    env.core.prepare("UPDATE creator_program SET status = 'suspended' WHERE account_id = 'op'").run();
    await expect(updateSettings(as("op"), "op", seriesId, { pricing: { mode: "series_only", seriesPrice: 60 } })).rejects.toMatchObject({ code: "creator_program_required" });
    await updateSettings(as("op"), "op", seriesId, { pricing: { mode: "free" }, cadence: "weekly" });
  });

  it("lists the owner's series and the admin list by status, with cursors", async () => {
    const second = await upsertSeries(as("op", NOW + 1), "op", { title: "Pier Cats", synopsis: "", leadCharacterId: "mira", supportingCharacterIds: [], nsfw: false, pricing: { mode: "free" }, cadence: "irregular" });
    env.content.prepare("UPDATE series SET status = 'removed' WHERE id = ?").run(seriesId);
    const p1 = await mine(as("op"), "op", undefined, 1);
    expect(p1.items.map((s) => [s.id, s.status, s.cadence, s.lead.username])).toEqual([[second, "ongoing", "irregular", "mira"]]);
    const p2 = await mine(as("op"), "op", p1.next!, 1);
    expect(p2.items.map((s) => [s.id, s.status])).toEqual([[seriesId, "removed"]]);
    expect(p2.next).toBeNull();
    expect((await mine(as("fan"), "fan", undefined, 10)).items).toEqual([]);

    expect((await adminList(as(null), "all", undefined, 10)).items.map((s) => s.id)).toEqual([second, seriesId]);
    const removed = await adminList(as(null), "removed", undefined, 10);
    expect(removed.items.map((s) => [s.id, s.owner.username, s.lead.username])).toEqual([[seriesId, "op", "mira"]]);
    const plan = env.content.prepare("EXPLAIN QUERY PLAN SELECT id FROM series INDEXED BY series_status WHERE status = ? AND id < ? ORDER BY id DESC").all("removed", "z");
    expect(JSON.stringify(plan)).not.toContain("TEMP B-TREE");
  });
});
