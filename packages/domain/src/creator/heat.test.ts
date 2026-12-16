import { beforeEach, describe, expect, it } from "vitest";
import * as analytics from "../analytics/index.ts";
import { tip, transfer } from "../commerce/index.ts";
import type { Ctx } from "../context.ts";
import { queueViews, recordViews } from "../posts/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { heatAllocations, heatAllocationsCsv, heatRuns, poolSize, pruneHeat, recordHeat, requestHeatRun, runHeatPool } from "./heat.ts";

const JAN = Date.UTC(2027, 0, 15, 12);
const FEB = Date.UTC(2027, 1, 1, 3);
let env: TestEnv;
const at = (now: number): Ctx => testCtx(env, null, now);
const signal = (accountId: string, signal: "like" | "reply" | "follow" | "watched" | "repost", subject: "post" | "account" | "series", id: string, now = JAN) =>
  recordHeat(at(now), { type: "recommend.signal", accountId, signal, subject, id });
const earnings = (id: string) => (env.commerce.prepare("SELECT earnings FROM points_balance WHERE account_id = ?").get(id) as { earnings: number } | undefined)?.earnings ?? 0;
const heatCredits = (id: string) => env.commerce.prepare("SELECT delta, idem_key FROM points_ledger WHERE account_id = ? AND reason = 'heat_pool'").all(id);
const fans = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `fan${from + i}`);

beforeEach(() => {
  env = testEnv({ "creator.heat_pool.min_score": 10, "creator.heat_pool.gold_share": 0.9, "commerce.cuts": { tip: 20, message: 20, drama: 20 }, "commerce.gold_cuts": { tip: 10, message: 10, drama: 10 } });
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, owner_id, verified, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("op", "human", "op", null, null);
  add.run("mira", "character", "mira", "op", null);
  add.run("gold", "human", "gold", null, "gold");
  add.run("bad", "human", "bad", null, null);
  add.run("low", "human", "low", null, null);
  add.run("spam", "human", "spam", null, null);
  for (const f of fans(120)) add.run(f, "human", f, null, null);
  const member = env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at) VALUES (?, 'approved', 0)");
  for (const id of ["op", "gold", "bad", "low"]) member.run(id);
  const post = env.content.prepare("INSERT INTO posts (id, author_id, kind, text, created_at, updated_at) VALUES (?, ?, 'post', 'x', 0, 0)");
  for (const id of ["op", "mira", "gold", "bad", "low"]) post.run(`p-${id}`, id);
  env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES ('fan0', 10000, 0)").run();
});

/** January's fees: 200 on a tip to op (20%), 100 on a paid message to gold (gold rate 10%) */
async function januaryFees() {
  await tip(at(JAN), "fan0", "op", 1000, null, null, "t1");
  await transfer(at(JAN), { payerId: "fan0", payeeId: "gold", points: 1000, paidReason: "message_sent", earnedReason: "message_received", ref: { type: "message", id: "m" }, idemKey: "m1" });
  await analytics.rollup(at(JAN), "2027-01-15");
}

describe("creator heat pool", () => {
  it("sizes the pool from the revenue, within the bounds and never above the revenue unless min_points says so", () => {
    const s = { share: 0.45, minPoints: 0, maxPoints: 200_000 };
    expect(poolSize(300, s)).toBe(135);
    expect(poolSize(1_000_000, { ...s, maxPoints: 200 })).toBe(200);
    expect(poolSize(100, { ...s, share: 1, maxPoints: 1000 })).toBe(100);
    expect(poolSize(-50, s)).toBe(0);
    expect(poolSize(100, { ...s, minPoints: 5000 })).toBe(5000);
  });

  it("counts distinct people per kind, never one's own family or restricted people, and pays by weighted score", async () => {
    await januaryFees();
    for (const f of fans(100)) await signal(f, "like", "post", "p-op");
    await signal("fan0", "like", "post", "p-op");
    await signal("mira", "like", "post", "p-op");
    await signal("spam", "like", "post", "p-op");
    env.core.prepare("INSERT INTO account_penalties (id, account_id, kind, reason, until, created_at) VALUES ('r1', 'spam', 'restrict', 'spam', ?, ?)").run(JAN + 3600_000, JAN - 3600_000);
    for (const f of fans(20)) await signal(f, "follow", "account", "mira");
    await signal("op", "follow", "account", "mira");
    for (const f of fans(10)) await signal(f, "reply", "post", "p-gold");
    for (const f of fans(50)) await signal(f, "like", "post", "p-bad");
    env.core.prepare("INSERT INTO account_penalties (id, account_id, kind, reason, created_at) VALUES ('t1', 'bad', 'takedown', 'post', ?)").run(JAN);
    for (const f of fans(5)) await signal(f, "like", "post", "p-low");
    // Next month's engagement is not January's
    await signal("fan110", "like", "post", "p-op", FEB);
    // Watching a series counts for its owner and lead
    env.content.prepare("INSERT INTO series (id, lead_id, owner_id, title, created_at, updated_at) VALUES ('s1', 'mira', 'op', 'S', 0, 0)").run();
    await signal("fan0", "watched", "series", "s1");
    // One's own content never counts
    await signal("op", "like", "post", "p-op");

    await runHeatPool(at(FEB), "2027-01");
    // Scores: op 100 likes + 1 watch = 101; mira 20 follows x5 + 1 watch = 101; gold 10 replies x3 = 30, x2 (gold); total 262
    const [run] = (await heatRuns(at(FEB), undefined, 10)).items;
    expect(run).toMatchObject({ month: "2027-01", status: "done", revenue: 300, pool: 135, totalScore: 262, recipients: 3, paid: 52 + 52 + 30 });
    const alloc = await heatAllocations(at(FEB), "2027-01", undefined, 10, async () => new Map());
    expect(alloc.items.map((a) => [a.account.id, a.score, a.weight, a.points])).toEqual([["mira", 101, 1, 52], ["op", 101, 1, 52], ["gold", 30, 2, 30]]);
    expect(alloc.items[0]!.counts).toEqual({ follow: 20, watch: 1 });
    expect(earnings("op")).toBe(800 + 52);
    expect(earnings("gold")).toBe(900 + 30);
    expect(heatCredits("mira")).toEqual([{ delta: 52, idem_key: "heat:2027-01:mira" }]);
    // Held like any other earnings credit
    expect(env.commerce.prepare("SELECT COUNT(*) AS n FROM earning_holds WHERE account_id = 'mira' AND points = 52").get()).toEqual({ n: 1 });
    expect(env.jobs.filter((j) => j.type === "notify" && j.kind === "heat_pool_paid").map((j) => (j as { subjectId: string }).subjectId).sort()).toEqual(["2027-01:30", "2027-01:52", "2027-01:52"]);

    // A rerun changes nothing, and a finished month cannot be rerun by staff
    await runHeatPool(at(FEB + 60_000), "2027-01");
    expect(heatCredits("op")).toHaveLength(1);
    await expect(requestHeatRun(at(FEB), "2027-01")).rejects.toMatchObject({ code: "conflict" });
    await expect(requestHeatRun(at(FEB), "2027-02")).rejects.toMatchObject({ code: "bad_request" });

    let csv = "";
    for await (const chunk of heatAllocationsCsv(at(FEB), "2027-01")) csv += chunk;
    expect(csv.split("\n")[1]).toBe("2027-01,mira,0,0,0,0,20,1,0,101,1,52," + new Date(FEB).toISOString());
  });

  it("pays a failed month's stored allocations once on a rerun, and only staff reruns a failed month", async () => {
    await januaryFees();
    for (const f of fans(30)) await signal(f, "like", "post", "p-op");
    env.commerce.prepare("INSERT INTO heat_pool_runs (month, status, revenue, share, gold_share, pool, total_score, recipients, computed_at, started_at) VALUES ('2027-01', 'failed', 300, 0.45, 0.9, 100, 30, 1, ?, ?)").run(FEB, FEB);
    env.commerce.prepare("INSERT INTO heat_pool_allocations (month, account_id, counts, score, weight, points) VALUES ('2027-01', 'op', '{\"like\":30}', 30, 1, 100)").run();
    await requestHeatRun(at(FEB), "2027-01");
    expect(env.jobs.at(-1)).toEqual({ type: "creator.heat_pool", month: "2027-01" });
    await runHeatPool(at(FEB), "2027-01");
    expect(heatCredits("op")).toEqual([{ delta: 100, idem_key: "heat:2027-01:op" }]);
    expect((await heatRuns(at(FEB), undefined, 10)).items[0]).toMatchObject({ status: "done", paid: 100, error: null });
  });

  it("counts each viewer once per creator and month, and only views of program members' posts by others", async () => {
    await januaryFees();
    env.content.prepare("INSERT INTO posts (id, author_id, kind, text, created_at, updated_at) VALUES ('p-op2', 'op', 'post', 'y', 0, 0), ('p-fan', 'fan1', 'post', 'z', 0, 0)").run();
    env.content.prepare("INSERT INTO posts (id, author_id, kind, text, status, created_at, updated_at) VALUES ('p-draft', 'low', 'post', 'd', 'draft', 0, 0)").run();
    // 60 viewers see two of op's posts and mira's; 5 views make one like
    for (const f of fans(60)) await recordViews(at(JAN), f, ["p-op", "p-op2", "p-mira"]);
    await recordViews(at(JAN), "fan0", ["p-op"]);
    // A post of someone outside the program, a draft, one's own post and one's own family count for nothing
    await recordViews(at(JAN), "fan2", ["p-fan", "p-draft"]);
    await recordViews(at(JAN), "op", ["p-op", "p-mira"]);
    const views = env.content.prepare("SELECT account_id, COUNT(*) AS n FROM heat_engagers WHERE kind = 'view' GROUP BY account_id ORDER BY account_id").all();
    expect(views).toEqual([{ account_id: "mira", n: 61 }, { account_id: "op", n: 60 }]);
    // Every published post of someone else gets a view count
    expect(env.bumps.filter(([k]) => k === "p-op")).toHaveLength(61);
    expect(env.bumps.filter(([k]) => k === "p-fan")).toHaveLength(1);
    expect(env.bumps.some(([k]) => k === "p-draft")).toBe(false);

    await runHeatPool(at(FEB), "2027-01");
    const alloc = await heatAllocations(at(FEB), "2027-01", undefined, 10, async () => new Map());
    // op: 60 viewers x 0.2 = 12; mira: the operator's views are family, 60 x 0.2 = 12
    expect(alloc.items.map((a) => [a.account.id, a.score, a.counts])).toEqual([["mira", 12, { view: 60 }], ["op", 12, { view: 60 }]]);
  });

  it("queues one posts.viewed job per batch", async () => {
    await queueViews(at(JAN), "fan1", ["p-op", "p-op", "p-mira"]);
    expect(env.jobs).toEqual([{ type: "posts.viewed", accountId: "fan1", ids: ["p-op", "p-mira"] }]);
    expect(env.content.prepare("SELECT COUNT(*) AS n FROM heat_engagers").get()).toEqual({ n: 0 });
  });

  it("keeps a month's heat rows until its run is computed", async () => {
    await signal("fan1", "like", "post", "p-op", Date.UTC(2026, 11, 5));
    const rows = () => (env.content.prepare("SELECT COUNT(*) AS n FROM heat_engagers").get() as { n: number }).n;
    await pruneHeat(at(FEB));
    expect(rows()).toBe(1);
    env.commerce.prepare("INSERT INTO heat_pool_runs (month, status, computed_at, started_at) VALUES ('2026-12', 'done', 1, 1)").run();
    await pruneHeat(at(FEB));
    expect(rows()).toBe(0);
  });
});
