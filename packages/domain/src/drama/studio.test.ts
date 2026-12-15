import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { dismissSeriesReports, report, resolve, setRemoved } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import {
  adminList,
  episodeAction,
  ingestEpisode,
  mine,
  priceBounds,
  search,
  searchBackfill,
  series,
  studioEpisodes,
  studioSeries,
  titleGrams,
  unlock,
  updateSettings,
  upsertSeries,
  type SeriesInput,
} from "./index.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
let env: TestEnv;
let seriesId: string;
const as = (id: string | null, now = NOW): Ctx => testCtx(env, id ? { id, tier: 0 } : null, now);
const base: SeriesInput = { title: "Letters from the Pier", synopsis: "", leadCharacterId: "mira", supportingCharacterIds: [], nsfw: false, pricing: { mode: "free" } };
const balanceOf = (id: string) => (env.commerce.prepare("SELECT balance FROM points_balance WHERE account_id = ?").get(id) as { balance: number }).balance;
const fund = (id: string, n: number) => env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES (?, ?, 0)").run(id, n);
const episodeRow = (id: string) => env.content.prepare("SELECT idx, status, publish_at FROM episodes WHERE id = ?").get(id) as { idx: number; status: string; publish_at: number | null } | undefined;
const jobTypes = () => env.jobs.map((j) => j.type);

/** The transcoder finishing an episode, as apps/jobs does it */
function transcoded(id: string, now = NOW) {
  env.content
    .prepare("UPDATE episodes SET hls_key = 'hls', poster_key = 'poster', status = CASE WHEN publish_at IS NULL OR publish_at <= ? THEN 'published' ELSE 'ready' END WHERE id = ? AND status = 'processing'")
    .run(now, id);
}

beforeEach(async () => {
  env = testEnv();
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("op", "human", "op", "Operator", null);
  add.run("mira", "character", "mira", "Mira", "op");
  add.run("noa", "character", "noa", "Noa", "op");
  add.run("rival", "human", "rival", "Rival", null);
  add.run("ren", "character", "ren", "Ren", "rival");
  add.run("fan", "human", "fan", "Fan", null);
  env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at) VALUES ('op', 'approved', 0)").run();
  seriesId = await upsertSeries(as("op"), "op", { ...base, genre: "suspense", plannedEpisodes: 24, cadence: "weekly", status: "draft", coverKey: "u/op/cover.jpg", supportingCharacterIds: ["noa"] });
});

describe("creating and editing a series", () => {
  it("stores the spec's fields and keeps a draft from everyone but its owner and the delivering studio", async () => {
    const d = await studioSeries(as("op"), "op", seriesId);
    expect([d.genre, d.plannedEpisodes, d.cadence, d.status, d.cover, d.supporting.map((a) => a.id)]).toEqual(["suspense", 24, "weekly", "draft", "https://m.test/u/op/cover.jpg", ["noa"]]);
    expect(await series(as("fan"), seriesId)).toBeNull();
    expect(await series(as(null), seriesId, { draftsFor: "rival" })).toBeNull();
    expect((await series(as(null), seriesId, { draftsFor: "op" }))!.status).toBe("draft");
    expect((await series(as("op"), seriesId))!.genre).toBe("suspense");
    await expect(studioSeries(as("rival"), "rival", seriesId)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("keeps omitted fields on edit, clears nulls, and fixes the lead", async () => {
    await upsertSeries(as("op"), "op", { ...base, id: seriesId, title: "Pier Letters", status: "ongoing", plannedEpisodes: null });
    const d = await studioSeries(as("op"), "op", seriesId);
    expect([d.title, d.cover, d.genre, d.cadence, d.plannedEpisodes, d.status, d.supporting]).toEqual(["Pier Letters", "https://m.test/u/op/cover.jpg", "suspense", "weekly", null, "ongoing", []]);
    expect((await series(as("fan"), seriesId))!.title).toBe("Pier Letters");

    await expect(upsertSeries(as("op"), "op", { ...base, id: seriesId, leadCharacterId: "noa" })).rejects.toMatchObject({ code: "bad_request" });
    await expect(upsertSeries(as("op"), "op", { ...base, supportingCharacterIds: ["ren"] })).rejects.toMatchObject({ code: "forbidden" });
    await expect(upsertSeries(as("op"), "op", { ...base, coverKey: "u/rival/x.jpg" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(upsertSeries(as("rival"), "rival", { ...base, id: seriesId })).rejects.toMatchObject({ code: "forbidden" });
    await expect(upsertSeries(as("op"), "op", { ...base, id: "missing" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("does not let a watched series go back to draft, and restores a takedown to its earlier status", async () => {
    await upsertSeries(as("op"), "op", { ...base, id: seriesId, status: "completed" });
    env.content.prepare("UPDATE series SET episodes = 3 WHERE id = ?").run(seriesId);
    await expect(upsertSeries(as("op"), "op", { ...base, id: seriesId, status: "draft" })).rejects.toMatchObject({ code: "series_published" });
    await setRemoved(as(null), "series", seriesId, true);
    await setRemoved(as(null), "series", seriesId, false);
    expect((await series(as(null), seriesId))!.status).toBe("completed");
  });

  it("lists delivered, planned and scheduled episodes in My dramas", async () => {
    const ep = (id: string, idx: number, status: string, at: number | null) =>
      env.content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, status, publish_at, created_at) VALUES (?, ?, ?, '', 'src', ?, ?, 0)").run(id, seriesId, idx, status, at);
    ep("a", 1, "published", null);
    ep("b", 2, "ready", NOW + 2 * HOUR);
    ep("c", 3, "ready", NOW + HOUR);
    ep("d", 4, "removed", null);
    env.content.prepare("UPDATE series SET episodes = 1 WHERE id = ?").run(seriesId);
    const [s] = (await mine(as("op"), "op", undefined, 10)).items;
    expect([s!.episodes, s!.delivered, s!.plannedEpisodes, s!.nextEpisodeAt]).toEqual([1, 3, 24, NOW + HOUR]);
  });
});

describe("price bounds", () => {
  it("enforces the defaults and a config override on create and on pricing changes", async () => {
    expect(await priceBounds(as(null))).toEqual({ episodePrice: { min: 5, max: 200 }, seriesPrice: { min: 100, max: 1200 }, maxFreeEpisodes: null });
    await expect(updateSettings(as("op"), "op", seriesId, { pricing: { mode: "per_episode", freeEpisodes: 2, pricePerEpisode: 201 } })).rejects.toMatchObject({ code: "price_out_of_range" });
    await expect(updateSettings(as("op"), "op", seriesId, { pricing: { mode: "series_only", seriesPrice: 99 } })).rejects.toMatchObject({ code: "price_out_of_range" });
    await expect(updateSettings(as("op"), "op", seriesId, { pricing: { mode: "per_episode", freeEpisodes: 2, pricePerEpisode: 30, seriesPrice: 2000 } })).rejects.toMatchObject({ code: "price_out_of_range" });
    await updateSettings(as("op"), "op", seriesId, { pricing: { mode: "per_episode", freeEpisodes: 40, pricePerEpisode: 30, seriesPrice: 400 } });

    env.config["drama.pricing_bounds"] = { episodePrice: { min: 10, max: 50 }, maxFreeEpisodes: 3 };
    expect(await priceBounds(as(null))).toEqual({ episodePrice: { min: 10, max: 50 }, seriesPrice: { min: 100, max: 1200 }, maxFreeEpisodes: 3 });
    await expect(upsertSeries(as("op"), "op", { ...base, pricing: { mode: "per_episode", freeEpisodes: 4, pricePerEpisode: 20 } })).rejects.toMatchObject({ code: "price_out_of_range" });
    await upsertSeries(as("op"), "op", { ...base, pricing: { mode: "per_episode", freeEpisodes: 3, pricePerEpisode: 20 } });
    // Pricing saved under the old bounds does not block editing anything else.
    await upsertSeries(as("op"), "op", { ...base, id: seriesId, title: "Renamed", pricing: { mode: "per_episode", freeEpisodes: 40, pricePerEpisode: 30, seriesPrice: 400 } });
    await updateSettings(as("op"), "op", seriesId, { pricing: { mode: "per_episode", freeEpisodes: 40, pricePerEpisode: 30, seriesPrice: 400 }, cadence: "daily" });
  });
});

describe("whole-series unlock alongside per-episode pricing", () => {
  beforeEach(async () => {
    await upsertSeries(as("op"), "op", { ...base, id: seriesId, status: "ongoing", pricing: { mode: "per_episode", freeEpisodes: 1, pricePerEpisode: 30, seriesPrice: 100 } });
    const ep = env.content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, hls_key, status, created_at) VALUES (?, ?, ?, '', 'src', 'hls', 'published', 0)");
    for (const i of [1, 2, 3, 4, 5]) ep.run(`ep${i}`, seriesId, i);
    fund("fan", 200);
  });

  it("sells single episodes and the whole series, which opens every episode including later ones", async () => {
    await unlock(as("fan"), "fan", seriesId, 2);
    expect(balanceOf("fan")).toBe(170);
    await unlock(as("fan"), "fan", seriesId, 0);
    expect(balanceOf("fan")).toBe(70);
    await unlock(as("fan"), "fan", seriesId, 0);
    expect(balanceOf("fan")).toBe(70);
    await unlock(as("fan"), "fan", seriesId, 3);
    expect(balanceOf("fan")).toBe(70);
    env.content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, hls_key, status, created_at) VALUES ('ep6', ?, 6, '', 'src', 'hls', 'published', 0)").run(seriesId);
    const d = await series(as("fan"), seriesId);
    expect(d!.seriesUnlocked).toBe(true);
    expect(d!.episodeList.every((e) => !e.locked)).toBe(true);
    expect((await series(as("rival"), seriesId))!.episodeList.map((e) => e.locked)).toEqual([false, true, true, true, true, true]);

    const list = await studioEpisodes(as("op"), "op", seriesId);
    expect(list.seriesUnlocks).toBe(1);
    expect(list.items.find((e) => e.idx === 2)!.unlocks).toBe(1);
  });

  it("refuses a whole-series unlock the pricing does not offer", async () => {
    await updateSettings(as("op"), "op", seriesId, { pricing: { mode: "per_episode", freeEpisodes: 1, pricePerEpisode: 30 } });
    await expect(unlock(as("fan"), "fan", seriesId, 0)).rejects.toMatchObject({ code: "bad_request" });
    expect(balanceOf("fan")).toBe(200);
  });
});

describe("episodes delivered by the partner studio", () => {
  const deliver = (index: number, publishAt?: number) => ingestEpisode(as(null), "studio-client", "op", { seriesId, index, title: `Episode ${index}`, sourceKey: `src/op/${index}.mp4`, durationMs: 60_000, publishAt });

  it("lists every status and lets the owner schedule, publish and unpublish", async () => {
    const held = await deliver(1);
    const later = await deliver(2, NOW + 5 * HOUR);
    const failed = await deliver(3);
    transcoded(held);
    env.content.prepare("UPDATE episodes SET status = 'ready', publish_at = NULL WHERE id = ?").run(held);
    transcoded(later);
    env.content.prepare("UPDATE episodes SET status = 'failed' WHERE id = ?").run(failed);
    const processing = await deliver(4);
    let list = await studioEpisodes(as("op"), "op", seriesId);
    expect(list.items.map((e) => [e.idx, e.status, e.publishAt])).toEqual([[4, "processing", null], [3, "failed", null], [2, "ready", NOW + 5 * HOUR], [1, "ready", null]]);
    await expect(studioEpisodes(as("rival"), "rival", seriesId)).rejects.toMatchObject({ code: "forbidden" });
    await expect(episodeAction(as("rival"), "rival", held, { action: "publish" })).rejects.toMatchObject({ code: "forbidden" });

    await expect(episodeAction(as("op"), "op", held, { action: "schedule", at: NOW - 1 })).rejects.toMatchObject({ code: "bad_request" });
    await episodeAction(as("op"), "op", processing, { action: "schedule", at: NOW + HOUR });
    transcoded(processing);
    expect(episodeRow(processing)).toMatchObject({ status: "ready", publish_at: NOW + HOUR });

    env.jobs.length = 0;
    await episodeAction(as("op"), "op", held, { action: "publish" });
    expect(episodeRow(held)).toMatchObject({ status: "published", publish_at: NOW });
    expect(env.jobs).toEqual([{ type: "drama.published", episodeId: held }]);
    expect((await studioSeries(as("op"), "op", seriesId)).episodes).toBe(1);
    await expect(episodeAction(as("op"), "op", held, { action: "publish" })).rejects.toMatchObject({ code: "conflict" });

    await episodeAction(as("op"), "op", held, { action: "rename", title: "The Lighthouse" });
    await episodeAction(as("op"), "op", held, { action: "unpublish" });
    expect(episodeRow(held)).toMatchObject({ status: "ready", publish_at: null });
    list = await studioEpisodes(as("op"), "op", seriesId);
    expect(list.items.find((e) => e.id === held)!.title).toBe("The Lighthouse");
    expect((await studioSeries(as("op"), "op", seriesId)).episodes).toBe(0);
  });

  it("will not unpublish an episode with buyers; removing it refunds them", async () => {
    await upsertSeries(as("op"), "op", { ...base, id: seriesId, status: "ongoing", pricing: { mode: "per_episode", freeEpisodes: 0, pricePerEpisode: 30 } });
    const id = await deliver(1);
    transcoded(id);
    fund("fan", 100);
    await unlock(as("fan"), "fan", seriesId, 1);
    await expect(episodeAction(as("op"), "op", id, { action: "unpublish" })).rejects.toMatchObject({ code: "episode_has_unlocks" });
    env.jobs.length = 0;
    await episodeAction(as("op"), "op", id, { action: "remove" });
    expect(episodeRow(id)!.status).toBe("removed");
    expect(env.jobs).toEqual([{ type: "drama.refund", seriesId, episodeIdx: 1 }]);
    await expect(episodeAction(as("op"), "op", id, { action: "rename", title: "x" })).rejects.toMatchObject({ code: "conflict" });
  });

  it("retries a failed transcode, discards a failed episode, and takes a redelivery of its number", async () => {
    const id = await deliver(1);
    await expect(deliver(1)).rejects.toMatchObject({ code: "conflict" });
    env.content.prepare("UPDATE episodes SET status = 'failed' WHERE id = ?").run(id);
    env.jobs.length = 0;
    await episodeAction(as("op"), "op", id, { action: "retry" });
    expect(episodeRow(id)!.status).toBe("processing");
    expect(env.jobs).toEqual([{ type: "media.transcode", key: "src/op/1.mp4", ownerId: "op", target: "episode", refId: id }]);

    env.content.prepare("UPDATE episodes SET status = 'failed' WHERE id = ?").run(id);
    await episodeAction(as("op"), "op", id, { action: "remove" });
    expect(episodeRow(id)).toBeUndefined();
    const again = await deliver(1);
    env.content.prepare("UPDATE episodes SET status = 'failed' WHERE id = ?").run(again);
    // A failed number is also replaced by a redelivery directly.
    const third = await deliver(1);
    expect(episodeRow(third)).toMatchObject({ idx: 1, status: "processing" });
    expect(episodeRow(again)).toBeUndefined();
    expect(jobTypes().filter((t) => t === "media.transcode")).toHaveLength(3);
  });
});

describe("admin reported filter", () => {
  it("lists series with open episode or comment reports, with their count", async () => {
    const other = await upsertSeries(as("op", NOW + 1), "op", { ...base, title: "Pier Cats" });
    const ep = env.content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, status, created_at) VALUES (?, ?, ?, '', 'src', 'published', 0)");
    ep.run("e1", seriesId, 1);
    ep.run("e2", other, 1);
    env.content.prepare("INSERT INTO episode_comments (id, episode_id, author_id, text, created_at) VALUES ('c1', 'e1', 'fan', 'hi', 0)").run();
    await report(as("fan"), "fan", "episode", "e1", "spam");
    await report(as("fan"), "fan", "comment", "c1", "harassment");
    await report(as("fan"), "fan", "post", "p1", "spam");
    const page = await adminList(as(null), "reported", undefined, 10);
    expect(page.items.map((s) => [s.id, s.openReports])).toEqual([[seriesId, 2]]);
    expect((await adminList(as(null), "all", undefined, 10)).items.map((s) => s.openReports)).toEqual([null, null]);

    for (const r of env.content.prepare("SELECT id FROM reports WHERE subject IN ('episode', 'comment')").all() as Array<{ id: string }>) await resolve(as(null), r.id, "dismissed");
    expect((await adminList(as(null), "reported", undefined, 10)).items).toEqual([]);
    const plan = JSON.stringify(env.content.prepare("EXPLAIN QUERY PLAN SELECT subject_id FROM reports INDEXED BY reports_open_subject WHERE subject = 'episode' AND status = 'open'").all());
    expect(plan).toContain("reports_open_subject");
  });
});

describe("admin search and report dismissal", () => {
  it("finds drafts by title words, series by operator or lead, and dismisses a series' reports together", async () => {
    const other = await upsertSeries(as("rival", NOW + 1), "rival", { ...base, title: "Harbor Lights", leadCharacterId: "ren" });
    expect((await adminList(as(null), "all", undefined, 10, "pier letters")).items.map((s) => s.id)).toEqual([seriesId]);
    expect((await adminList(as(null), "draft", undefined, 10, "pier")).items.map((s) => s.id)).toEqual([seriesId]);
    expect((await adminList(as(null), "ongoing", undefined, 10, "pier")).items).toEqual([]);
    expect((await adminList(as(null), "all", undefined, 10, "@ren")).items.map((s) => s.id)).toEqual([other]);
    expect((await adminList(as(null), "all", undefined, 10, "@op")).items.map((s) => s.id)).toEqual([seriesId]);

    env.content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, status, created_at) VALUES ('e1', ?, 1, '', 'src', 'published', 0)").run(other);
    await report(as("fan"), "fan", "episode", "e1", "spam");
    await report(as("fan"), "fan", "series", other, "other");
    expect((await adminList(as(null), "reported", undefined, 10)).items.map((s) => [s.id, s.openReports])).toEqual([[other, 2]]);
    expect((await adminList(as(null), "reported", undefined, 10, "harbor")).items.map((s) => [s.id, s.openReports])).toEqual([[other, 2]]);
    expect(await dismissSeriesReports(as("op"), other)).toBe(2);
    expect((await adminList(as(null), "reported", undefined, 10)).items).toEqual([]);
    expect(env.jobs.filter((j) => j.type === "notify" && "kind" in j && j.kind === "report_dismissed")).toHaveLength(1);
  });
});

describe("short title search", () => {
  // CJK written as escapes: source files hold no CJK text (scripts/check-boundaries.mjs).
  const LOVE = "\u604b\u7231";
  const title = `${LOVE}\u65e5\u8bb0`;

  it("indexes single non-ASCII characters and letter pairs", () => {
    expect(titleGrams("Ab c")).toEqual(["ab"]);
    expect(titleGrams(LOVE)).toEqual(["\u604b", "\u604b\u7231", "\u7231"]);
  });

  it("finds 1- and 2-character queries through series_grams, for visible series only", async () => {
    const shown = await upsertSeries(as("op"), "op", { ...base, title });
    expect((await search(as(null), "\u7231", 10)).map((s) => s.id)).toEqual([shown]);
    expect((await search(as(null), LOVE, 10)).map((s) => s.id)).toEqual([shown]);
    expect((await search(as(null), `\u7231 \u8bb0`, 10)).map((s) => s.id)).toEqual([shown]);
    expect(await search(as(null), "\u7231 x", 10)).toEqual([]);
    // The draft created in beforeEach is indexed too, but not shown.
    expect((await search(as(null), "Pi", 10)).map((s) => s.id)).toEqual([]);
    expect(await search(as(null), "e", 10)).toEqual([]);
    await upsertSeries(as("op"), "op", { ...base, id: shown, title: "Harbor" });
    expect(await search(as(null), "\u7231", 10)).toEqual([]);
    const plan = JSON.stringify(env.content.prepare("EXPLAIN QUERY PLAN SELECT series_rowid FROM series_grams WHERE gram = ? LIMIT 10").all("ab"));
    expect(plan).toContain("PRIMARY KEY");
  });

  it("backfills series written before the index existed", async () => {
    env.content.prepare("INSERT INTO series (id, lead_id, owner_id, title, created_at, updated_at) VALUES ('old', 'mira', 'op', ?, 0, 0)").run(title);
    expect(await search(as(null), "\u7231", 10)).toEqual([]);
    await searchBackfill(as(null));
    expect((await search(as(null), "\u7231", 10)).map((s) => s.id)).toEqual(["old"]);
  });
});
