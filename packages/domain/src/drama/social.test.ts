import { beforeEach, describe, expect, it } from "vitest";
import { balance } from "../commerce/index.ts";
import type { Ctx } from "../context.ts";
import { decideAppeal, episodeScanSource, fileAppeal, markEpisodeClean, queue, report, setRemoved, takeDownEpisode } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { analytics, searchEpisodes, comment, comments, deleteComment, follow, following, like, playback, recordStart, refundTakedown, search, series, takeDown, tip, unlock, upsertSeries } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
let seriesId: string;
const as = (id: string | null, now = NOW): Ctx => testCtx(env, id ? { id, tier: 0 } : null, now);

function episode(id: string, idx: number, status = "published", publishAt: number | null = null) {
  env.content
    .prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, hls_key, poster_key, status, publish_at, created_at) VALUES (?, ?, ?, ?, 'src', 'hls', 'poster', ?, ?, 0)")
    .run(id, seriesId, idx, `Episode ${idx}`, status, publishAt);
}
const points = (id: string) => env.commerce.prepare("SELECT balance, earnings FROM points_balance WHERE account_id = ?").get(id) as { balance: number; earnings: number };
const fund = (id: string, n: number) => env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES (?, ?, 0)").run(id, n);

/** Runs the drama.refund jobs dispatched so far, as the queue consumer would. */
async function drainRefunds() {
  for (let job = env.jobs.shift(); job; job = env.jobs.shift()) if (job.type === "drama.refund") await refundTakedown(as(null), job.seriesId, job.episodeIdx);
}

beforeEach(async () => {
  env = testEnv();
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("op", "human", "op", "Operator", null);
  add.run("mira", "character", "mira", "Mira", "op");
  add.run("fan", "human", "fan", "Fan", null);
  env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at) VALUES ('op', 'approved', 0)").run();
  seriesId = await upsertSeries(as("op"), "op", {
    title: "Letters from the Pier",
    synopsis: "",
    leadCharacterId: "mira",
    supportingCharacterIds: [],
    nsfw: false,
    pricing: { mode: "per_episode", freeEpisodes: 1, pricePerEpisode: 30 },
    cadence: "weekly",
  });
  episode("ep1", 1);
  episode("ep2", 2);
  episode("ep3", 3, "ready", NOW + 3_600_000);
  fund("fan", 100);
});

describe("episode likes and comments", () => {
  it("counts each like once through CounterShard and reports the viewer's state", async () => {
    await like(as("fan"), "fan", "ep1", true);
    await like(as("fan"), "fan", "ep1", true);
    await like(as("fan"), "fan", "ep1", false);
    await like(as("fan"), "fan", "ep1", false);
    await like(as("fan"), "fan", "ep2", true);
    expect(env.bumps).toEqual([["e:ep1", "likes", 1], ["e:ep1", "likes", -1], ["e:ep2", "likes", 1]]);
    const d = await series(as("fan"), seriesId);
    expect(d!.episodeList.map((e) => e.liked)).toEqual([false, true]);
    await expect(like(as("fan"), "fan", "ep3", true)).rejects.toMatchObject({ code: "not_found" });
  });

  it("lists comments oldest first with a cursor; the author and the series owner may delete", async () => {
    const a = await comment(as("fan", NOW), "fan", "ep1", "first");
    await comment(as("op", NOW + 1), "op", "ep1", "second");
    const c = await comment(as("fan", NOW + 2), "fan", "ep1", "third");
    const p1 = await comments(as("fan"), "ep1", undefined, 2);
    expect(p1.items.map((x) => [x.text, x.mine, x.author.username])).toEqual([["first", true, "fan"], ["second", false, "op"]]);
    const p2 = await comments(as("fan"), "ep1", p1.next!, 2);
    expect(p2.items.map((x) => x.text)).toEqual(["third"]);
    expect(p2.next).toBeNull();

    await expect(deleteComment(as("mira"), "mira", a.id)).rejects.toMatchObject({ code: "forbidden" });
    await deleteComment(as("op"), "op", a.id);
    await deleteComment(as("fan"), "fan", c.id);
    expect((await comments(as(null), "ep1", undefined, 10)).items.map((x) => x.text)).toEqual(["second"]);
    expect(env.bumps.filter(([k]) => k === "e:ep1").map(([, f, d]) => `${f}${d}`)).toEqual(["replies1", "replies1", "replies1", "replies-1", "replies-1"]);
  });
});

describe("episode tips", () => {
  it("pays the series owner minus the platform fee, only while they are in the creator program", async () => {
    await tip(as("fan"), "fan", "ep1", 50, null, "t1");
    expect(points("fan").balance).toBe(50);
    expect(points("op").earnings).toBe(40);
    env.core.prepare("UPDATE creator_program SET status = 'suspended' WHERE account_id = 'op'").run();
    await expect(tip(as("fan"), "fan", "ep1", 10, null, "t2")).rejects.toMatchObject({ code: "creator_program_required" });
    expect((await series(as("fan"), seriesId))!.tippable).toBe(false);
  });
});

describe("caught up", () => {
  it("reports the next scheduled episode and the cadence", async () => {
    const d = await series(as("fan"), seriesId);
    expect(d!.episodeList.map((e) => e.idx)).toEqual([1, 2]);
    expect(d!.nextEpisode).toEqual({ idx: 3, at: NOW + 3_600_000 });
    expect(d!.cadence).toBe("weekly");
    expect((await series(as("fan", NOW + 3_600_000), seriesId))!.nextEpisode).toBeNull();
  });
});

describe("unlocks", () => {
  it("charges once, rejects unpublished episodes and short balances", async () => {
    await unlock(as("fan"), "fan", seriesId, 2);
    await unlock(as("fan"), "fan", seriesId, 2);
    expect(points("fan").balance).toBe(70);
    expect((await series(as("fan"), seriesId))!.episodeList[1]!.locked).toBe(false);
    await expect(unlock(as("fan"), "fan", seriesId, 3)).rejects.toMatchObject({ code: "not_found" });
    fund("poor", 10);
    await expect(unlock(as("poor"), "poor", seriesId, 2)).rejects.toMatchObject({ code: "payment_required" });
  });
});

describe("playback renewal", () => {
  const renew = (who: string | null, ep: string, now = NOW) => playback(as(who, now), ep).then((r) => r.hls, (e: { code: string }) => e.code);

  it("renews free episodes for anyone and paid ones for buyers only", async () => {
    expect(await renew(null, "ep1")).toBe("https://m.test/play/ep1");
    expect(await renew("fan", "ep2")).toBe("forbidden");
    await unlock(as("fan"), "fan", seriesId, 2);
    expect(await renew("fan", "ep2")).toBe("https://m.test/play/ep2");
    expect(await renew("fan", "ep3")).toBe("not_found");
  });

  it("stops renewing once a takedown refunded the unlock, and after a restore too", async () => {
    await unlock(as("fan"), "fan", seriesId, 2);
    await setRemoved(as(null), "episode", "ep2", true);
    expect(await renew("fan", "ep2")).toBe("not_found");
    await drainRefunds();
    await setRemoved(as(null), "episode", "ep2", false);
    expect(await renew("fan", "ep2")).toBe("forbidden");
    expect(await renew("fan", "ep1")).toBe("https://m.test/play/ep1");
  });

  it("keeps renewing for whole-series buyers and tippers", async () => {
    env.content.prepare("UPDATE series SET pricing = ? WHERE id = ?").run(JSON.stringify({ mode: "per_episode", freeEpisodes: 1, pricePerEpisode: 30, seriesPrice: 50, freeForTippers: true }), seriesId);
    await unlock(as("fan"), "fan", seriesId, 0);
    expect(await renew("fan", "ep2")).toBe("https://m.test/play/ep2");
    env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('tipper', 'human', 'tipper', 'Tipper', 0, 0)").run();
    fund("tipper", 100);
    expect(await renew("tipper", "ep2")).toBe("forbidden");
    await tip(as("tipper"), "tipper", "ep1", 10, null, "t1");
    expect(await renew("tipper", "ep2")).toBe("https://m.test/play/ep2");
  });

  it("gives no poster URL while the AI block on the poster stands", async () => {
    env.content.prepare("UPDATE episodes SET poster_moderation = 'blocked' WHERE id = 'ep1'").run();
    expect((await series(as("fan"), seriesId))!.episodeList.map((e) => e.poster)).toEqual([null, "https://m.test/poster/ep2"]);
  });
});

describe("takedown refunds", () => {
  it("refunds an episode's buyers once, claws back the creator's share and revokes access", async () => {
    await unlock(as("fan"), "fan", seriesId, 2);
    expect(points("op").earnings).toBe(24);
    await setRemoved(as(null), "episode", "ep2", true);
    await drainRefunds();
    // A redelivered job changes nothing.
    await refundTakedown(as(null), seriesId, 2);
    expect(points("fan").balance).toBe(100);
    expect(points("op").earnings).toBe(0);
    const ledger = env.commerce.prepare("SELECT account_id, delta, bucket FROM points_ledger WHERE reason IN ('refund', 'clawback') ORDER BY account_id").all();
    expect(ledger).toEqual([{ account_id: "fan", delta: 30, bucket: "balance" }, { account_id: "op", delta: -24, bucket: "earnings" }]);

    // Restored: the refunded buyer pays again under a fresh key, and can be refunded again later.
    await setRemoved(as(null), "episode", "ep2", false);
    expect((await series(as("fan"), seriesId))!.episodeList[1]!.locked).toBe(true);
    await unlock(as("fan", NOW + 10), "fan", seriesId, 2);
    expect(points("fan").balance).toBe(70);
    await setRemoved(as(null, NOW + 20), "episode", "ep2", true);
    await drainRefunds();
    expect(points("fan").balance).toBe(100);
  });

  it("claws back the creator's whole share even past zero", async () => {
    await unlock(as("fan"), "fan", seriesId, 2);
    env.commerce.prepare("UPDATE points_balance SET earnings = 10 WHERE account_id = 'op'").run();
    await setRemoved(as(null), "episode", "ep2", true);
    await drainRefunds();
    expect(points("fan").balance).toBe(100);
    expect(env.commerce.prepare("SELECT earnings FROM points_balance WHERE account_id = 'op'").get()).toEqual({ earnings: -14 });
  });

  it("skips the refund when the takedown was reverted before the job ran", async () => {
    await unlock(as("fan"), "fan", seriesId, 2);
    await setRemoved(as(null), "episode", "ep2", true);
    await setRemoved(as(null), "episode", "ep2", false);
    await drainRefunds();
    expect(points("fan").balance).toBe(70);
  });

  it("refunds every unlock of a series taken down by its creator or by staff", async () => {
    env.content.prepare("UPDATE series SET pricing = ? WHERE id = ?").run(JSON.stringify({ mode: "series_only", seriesPrice: 60 }), seriesId);
    await unlock(as("fan"), "fan", seriesId, 1);
    expect(points("fan").balance).toBe(40);
    await expect(takeDown(as("fan"), "fan", seriesId)).rejects.toMatchObject({ code: "forbidden" });
    await takeDown(as("op"), "op", seriesId);
    await drainRefunds();
    expect(points("fan").balance).toBe(100);
    expect(await series(as("fan"), seriesId)).toBeNull();

    await setRemoved(as(null), "series", seriesId, false);
    await unlock(as("fan", NOW + 10), "fan", seriesId, 1);
    await setRemoved(as(null), "series", seriesId, true);
    await drainRefunds();
    expect(points("fan").balance).toBe(100);
    expect((await balance(as("fan"), "fan")).balance).toBe(100);
  });

  it("takes reports on a series, shows it in the queue and closes them on takedown", async () => {
    await report(as("fan"), "fan", "series", seriesId, "spam");
    const page = await queue({ ...as("mod"), viewer: { id: "mod", tier: 0, role: "moderator" } }, undefined, 10);
    expect(page.items[0]!.target).toMatchObject({ kind: "series", id: seriesId, author: { id: "op" }, removed: false });
    await setRemoved({ ...as("mod"), viewer: { id: "mod", tier: 0, role: "moderator" } }, "series", seriesId, true);
    expect(env.content.prepare("SELECT status FROM reports WHERE subject = 'series'").get()).toEqual({ status: "actioned" });
    expect(env.jobs.some((j) => j.type === "notify" && j.kind === "report_actioned" && j.accountId === "fan")).toBe(true);
  });

  it("revokes refunded whole-series and per-episode unlocks, so a restore by appeal leaves them locked", async () => {
    env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('fan2', 'human', 'fan2', 'Fan 2', 0, 0), ('mod', 'human', 'mod', 'Mod', 0, 0), ('mod2', 'human', 'mod2', 'Mod 2', 0, 0)").run();
    fund("fan2", 100);
    env.content.prepare("UPDATE series SET pricing = ? WHERE id = ?").run(JSON.stringify({ mode: "per_episode", freeEpisodes: 1, pricePerEpisode: 30, seriesPrice: 50 }), seriesId);
    await unlock(as("fan"), "fan", seriesId, 0);
    await unlock(as("fan2"), "fan2", seriesId, 2);
    const open = async (who: string) => (await series(as(who), seriesId))!.episodeList.map((e) => [e.idx, e.locked, e.hls !== null]);
    expect(await open("fan")).toEqual([[1, false, true], [2, false, true]]);
    expect(await open("fan2")).toEqual([[1, false, true], [2, false, true]]);

    await setRemoved({ ...as("mod"), viewer: { id: "mod", tier: 0, role: "moderator" } }, "series", seriesId, true);
    await drainRefunds();
    expect([points("fan").balance, points("fan2").balance]).toEqual([100, 100]);
    expect(env.commerce.prepare("SELECT account_id, episode_idx FROM unlocks WHERE refunded_at IS NOT NULL ORDER BY account_id").all()).toEqual([
      { account_id: "fan", episode_idx: 0 },
      { account_id: "fan2", episode_idx: 2 },
    ]);

    const decision = (env.core.prepare("SELECT id FROM account_penalties WHERE subject = 'series'").get() as { id: string }).id;
    const appeal = await fileAppeal(as("op"), "op", decision, "Nothing wrong with it");
    env.jobs.length = 0;
    await decideAppeal(as("mod2"), "mod2", appeal.appeal!.id, "reversed", null);
    // Back on the shelf with the free episode open; what was refunded has to be unlocked again
    expect(await open("fan")).toEqual([[1, false, true], [2, true, false]]);
    expect(await open("fan2")).toEqual([[1, false, true], [2, true, false]]);
    expect(env.jobs.some((j) => j.type === "drama.refund")).toBe(false);
    await unlock(as("fan2", NOW + 10), "fan2", seriesId, 2);
    expect(points("fan2").balance).toBe(70);
    expect(await open("fan2")).toEqual([[1, false, true], [2, false, true]]);
  });

  it("tells each refunded viewer once", async () => {
    await unlock(as("fan"), "fan", seriesId, 2);
    await setRemoved(as(null), "episode", "ep2", true);
    env.jobs.length = 0;
    await refundTakedown(as(null), seriesId, 2);
    await refundTakedown(as(null), seriesId, 2);
    expect(env.jobs.filter((j) => j.type === "notify" && j.kind === "unlock_refunded")).toEqual([{ type: "notify", accountId: "fan", kind: "unlock_refunded", actorId: "", subjectId: seriesId }]);
  });

  it("scans each episode poster once", async () => {
    expect(await episodeScanSource(as(null), "ep1")).toEqual({ imageKey: "poster", ownerId: "op" });
    await markEpisodeClean(as(null), "ep1");
    expect(await episodeScanSource(as(null), "ep1")).toBeNull();
  });

  it("takes down an episode whose poster was blocked, files a report and refunds", async () => {
    await unlock(as("fan"), "fan", seriesId, 2);
    await takeDownEpisode(as(null), "ep2", ["child_sexual_exploitation"]);
    const e = env.content.prepare("SELECT status, poster_moderation FROM episodes WHERE id = 'ep2'").get();
    expect(e).toEqual({ status: "removed", poster_moderation: "blocked" });
    expect(env.content.prepare("SELECT subject, subject_id, reporter_id FROM reports").all()).toEqual([{ subject: "episode", subject_id: "ep2", reporter_id: "system" }]);
    expect(env.jobs.some((j) => j.type === "notify" && j.kind === "content_removed" && j.accountId === "op")).toBe(true);
    await drainRefunds();
    expect(points("fan").balance).toBe(100);
  });
});

describe("series search", () => {
  it("matches titles through the trigram index, short queries by substring, and drops removed series", async () => {
    const other = await upsertSeries(as("op"), "op", { title: "Pier Cats", synopsis: "", leadCharacterId: "mira", supportingCharacterIds: [], nsfw: false, pricing: { mode: "free" } });
    expect((await search(as(null), "pier", 10)).map((s) => s.id).sort()).toEqual([seriesId, other].sort());
    expect((await search(as(null), "letters", 10)).map((s) => s.id)).toEqual([seriesId]);
    expect((await search(as(null), "Pi", 10)).map((s) => s.id).sort()).toEqual([seriesId, other].sort());
    // Renames reindex.
    await upsertSeries(as("op"), "op", { id: other, title: "Harbor Cats", synopsis: "", leadCharacterId: "mira", supportingCharacterIds: [], nsfw: false, pricing: { mode: "free" } });
    expect((await search(as(null), "pier", 10)).map((s) => s.id)).toEqual([seriesId]);
    await setRemoved(as(null), "series", seriesId, true);
    expect(await search(as(null), "pier", 10)).toEqual([]);
    expect(await search(as(null), "  ", 10)).toEqual([]);
  });
});

describe("following and studio stats", () => {
  it("lists followed series with the viewer's progress and the next scheduled episode", async () => {
    await follow(as("fan"), "fan", seriesId, true);
    const ctx = as("fan");
    ctx.realtime.watching = { recent: async () => [{ seriesId, episode: 1, at: NOW }], last: async () => 1, record: async () => {} };
    const [f] = await following(ctx, "fan");
    expect(f).toMatchObject({ id: seriesId, watched: 1, nextAt: new Date(NOW + 3_600_000).toISOString() });
  });

  it("counts plays, starts and new followers per period against the period before", async () => {
    const day = Math.floor(NOW / 86_400_000);
    const row = env.content.prepare("INSERT INTO series_views_daily (series_id, day, views, starts, follows) VALUES (?, ?, ?, ?, ?)");
    row.run(seriesId, day, 30, 50, 4);
    row.run(seriesId, day - 8, 10, 20, 1);
    await follow(as("fan"), "fan", seriesId, true);
    await recordStart(as("fan"), "ep1");
    expect(env.bumps).toContainEqual(["e:ep1", "reposts", 1]);
    const week = await analytics(as("op"), "op", seriesId, "7d");
    expect(week).toMatchObject({ views: 30, newFollowers: 5, completion: 0.6, previous: { views: 10, newFollowers: 1, completion: 0.5 } });
    expect((await analytics(as("op"), "op", seriesId, "all")).previous).toBeNull();
  });
});

describe("episode search", () => {
  it("finds published episodes by a title term of 3+ characters or by a 2-character term", async () => {
    env.content.prepare("UPDATE episodes SET title = 'The Pier at night' WHERE id = 'ep2'").run();
    expect((await searchEpisodes(as("fan"), "pier", 5)).map((e) => [e.id, e.free, e.series.id])).toEqual([["ep2", false, seriesId]]);
    expect((await searchEpisodes(as("fan"), "at", 5)).map((e) => e.id)).toEqual(["ep2"]);
    // Not yet published: not found until it is
    env.content.prepare("UPDATE episodes SET title = 'Pier again' WHERE id = 'ep3'").run();
    expect((await searchEpisodes(as("fan"), "pier", 5)).map((e) => e.id)).toEqual(["ep2"]);
    env.content.prepare("UPDATE episodes SET status = 'published' WHERE id = 'ep3'").run();
    expect((await searchEpisodes(as("fan"), "pier", 5)).map((e) => e.id).sort()).toEqual(["ep2", "ep3"]);
    expect((await searchEpisodes(as("fan"), "Episode 1", 5)).map((e) => [e.id, e.free])).toEqual([["ep1", true]]);
  });
});
