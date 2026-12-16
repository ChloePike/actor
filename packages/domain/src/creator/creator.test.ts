import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { analytics, apply, approvedAmong, decide, members, rates, requireCanWithdraw, requireCreator, setSuspended, status, view } from "./index.ts";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
let env: TestEnv;
const as = (now = NOW): Ctx => testCtx(env, { id: "op", tier: 2 }, now);
const tiers = { "0": { monetization: false }, "2": { monetization: true } };

beforeEach(() => {
  env = testEnv({ tiers, "creator.min_followers": 100, "creator.min_posts_30d": 3 });
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, owner_id, tier, followers, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)");
  add.run("op", "human", "op", null, 2, 40);
  add.run("mira", "character", "mira", "op", 0, 70);
  add.run("fan", "human", "fan", null, 0, 0);
  const post = env.content.prepare("INSERT INTO posts (id, author_id, kind, text, created_at, updated_at) VALUES (?, ?, 'post', 'x', 0, 0)");
  const id = (t: number, n: number) => t.toString(36).padStart(10, "0") + String(n).padStart(10, "0");
  post.run(id(NOW - DAY, 1), "op");
  post.run(id(NOW - 2 * DAY, 2), "mira");
  post.run(id(NOW - 3 * DAY, 3), "mira");
  post.run(id(NOW - 40 * DAY, 4), "op");
});

describe("creator program", () => {
  it("checks tier, followers and posts across the operator and its Characters, and the takedown record", async () => {
    const v = await view(as(), "op");
    expect(v.strikeId).toBe(null);
    expect(v.checks).toEqual([
      { key: "tier", ok: true, value: 1, required: 1 },
      { key: "followers", ok: true, value: 110, required: 100 },
      { key: "posts", ok: true, value: 3, required: 3 },
      { key: "clean", ok: true, value: 0, required: 0 },
    ]);
    env.core.prepare("INSERT INTO account_penalties (id, account_id, kind, reason, created_at) VALUES ('x', 'mira', 'takedown', 'post', ?)").run(NOW - 10 * DAY);
    env.core.prepare("INSERT INTO message_pricing (account_id, per_message, updated_at) VALUES ('mira', 5, 0)").run();
    const after = await view(as(), "op");
    expect(after).toMatchObject({ eligible: false, strikeId: "x", pricedAccounts: 1 });
    await expect(apply(as(), "op", after.agreement)).rejects.toMatchObject({ code: "creator_not_eligible" });
    // Past the clean period it no longer counts
    expect((await view(as(NOW + 90 * DAY), "op")).checks.find((c) => c.key === "clean")?.ok).toBe(true);
  });

  it("requires the current agreement, makes rejected applicants wait, and covers the operator's Characters", async () => {
    const { agreement } = await view(as(), "op");
    await expect(apply(as(), "op", "old")).rejects.toMatchObject({ code: "bad_request" });
    await apply(as(), "op", agreement);
    expect(await status(as(), "op")).toBe("applied");
    await decide(as(), "admin", "op", false);
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "op", kind: "creator_rejected", actorId: "", subjectId: "op" });
    const waiting = await view(as(NOW + DAY), "op");
    expect(waiting.reapplyAt).toBe(NOW + 30 * DAY);
    await expect(apply(as(NOW + DAY), "op", agreement)).rejects.toMatchObject({ code: "creator_not_eligible" });
    env.core.prepare("UPDATE creator_program SET decided_at = ? WHERE account_id = 'op'").run(NOW - 31 * DAY);
    await apply(as(), "op", agreement);
    await decide(as(), "admin", "op", true);
    expect(await status(as(), "mira")).toBe("approved");
    expect([...(await approvedAmong(as(), ["mira", "fan"]))]).toEqual(["mira"]);
    // Characters cannot apply on their own
    await expect(apply(testCtx(env, { id: "mira", tier: 0 }, NOW), "mira", agreement)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("reports followers, interactions, revenue and spending over the range", async () => {
    env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at) VALUES ('op', 'approved', 0)").run();
    const follow = env.core.prepare("INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, 'op', ?)");
    follow.run("a", NOW - DAY);
    follow.run("b", NOW - DAY);
    follow.run("c", NOW - 20 * DAY);
    const ledger = env.commerce.prepare("INSERT INTO points_ledger (id, account_id, delta, bucket, reason, created_at) VALUES (?, 'op', ?, ?, ?, 0)");
    const id = (t: number, n: number) => t.toString(36).padStart(10, "0") + String(n).padStart(10, "0");
    ledger.run(id(NOW - DAY, 1), 80, "earnings", "tip_received");
    ledger.run(id(NOW - DAY, 2), 40, "earnings", "message_received");
    ledger.run(id(NOW - DAY, 3), -100, "balance", "boost");
    ledger.run(id(NOW - DAY, 4), 30, "balance", "refund");
    ledger.run(id(NOW - 20 * DAY, 5), 500, "earnings", "tip_received");
    ledger.run(id(NOW - DAY, 6), 25, "earnings", "heat_pool");
    const a = await analytics(as(), "op", 7);
    expect(a.followers).toEqual({ total: 40, gained: 2 });
    expect(a.revenue).toEqual({ tips: 80, messages: 40, drama: 0, heatPool: 25 });
    expect(a.spent).toBe(70);
    expect(a.daily).toEqual([{ day: new Date(NOW - DAY).toISOString().slice(0, 10), followers: 2, interactions: 0 }]);
    expect(a.chats).toBeNull();
    expect(a.topPosts.map((p) => p.text)).toEqual(["x"]);
    expect((await analytics(as(), "fan", 7)).revenue).toBeNull();
  });

  it("adds a Character's chats, interactions per day and what its owner spent generating media for it", async () => {
    env.content.prepare("UPDATE posts SET likes = 3, replies = 1, created_at = ? WHERE author_id = 'mira'").run(NOW - 2 * DAY);
    env.core.prepare("INSERT INTO relationships (user_id, character_id, last_user_message_at, updated_at) VALUES ('fan', 'mira', ?, 0)").run(NOW - DAY);
    env.commerce
      .prepare("INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, created_at) VALUES ('g1', 'op', -10, 'balance', 'generation', 'character', 'mira', ?)")
      .run(NOW - DAY);
    const a = await analytics(as(), "mira", 7);
    expect(a.chats).toBe(1);
    expect(a.spent).toBe(10);
    expect(a.daily).toEqual([{ day: new Date(NOW - 2 * DAY).toISOString().slice(0, 10), followers: 0, interactions: 8 }]);
  });

  it("splits a Character's generation cost by where the media went and counts the people who paid in its chats", async () => {
    const id = (t: number, n: number) => t.toString(36).padStart(10, "0") + String(n).padStart(10, "0");
    const row = env.commerce.prepare("INSERT INTO points_ledger (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const at = NOW - DAY;
    let n = 0;
    const add = (account: string, delta: number, bucket: string, reason: string, refType: string, refId: string, idem: string) => row.run(id(at, ++n), account, delta, bucket, reason, refType, refId, idem, at);
    add("op", -3, "balance", "generation", "character", "mira", "gen:post:mira:1");
    add("op", -3, "balance", "generation", "character", "mira", "gen:story:mira:2");
    add("op", -3, "balance", "generation", "character", "mira", "gen:dm:mira:fan:3");
    add("op", -60, "balance", "generation", "character", "mira", "gen:video:dm:mira:fan:3");
    add("op", 60, "balance", "refund", "character", "mira", "refund:video:v1");
    add("op", -3, "balance", "generation", "character", "mira", "gen:ask:g1");
    // Earnings: two messages and a library photo from one fan, a generated photo for another
    add("mira", 9, "earnings", "message_received", "message", "dm-a:c1", "msg:dm-a:fan:c1:mira:earn");
    add("mira", 9, "earnings", "message_received", "message", "dm-a:c2", "msg:dm-a:fan:c2:mira:earn");
    add("mira", 3, "earnings", "message_received", "asset", "dm-a:asset1", "asset:dm-a:fan:asset1:earn");
    add("mira", 3, "earnings", "message_received", "asset", "dm-b:asset2", "asset:gen:g1:earn");
    const a = await analytics(as(), "mira", 7);
    expect(a.paidChats).toBe(2);
    expect(a.generation).toEqual({ posts: { items: 2, points: 6 }, chat: { items: 3, points: 6, reused: 1 }, points: 12 });
    expect(a.spent).toBe(12);
    const own = await analytics(as(), "op", 7);
    expect([own.paidChats, own.generation]).toEqual([null, null]);
  });
});

describe("removal and rates", () => {
  beforeEach(() => {
    env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at, decided_at) VALUES ('op', 'approved', 0, 1)").run();
  });

  it("removes a member with a reason, keeps the wallet open, and reinstates", async () => {
    expect(await setSuspended(as(), "admin", "op", true, "fraud")).toBe(true);
    expect(await setSuspended(as(), "admin", "op", true, "fraud")).toBe(false);
    expect(await status(as(), "mira")).toBe("suspended");
    await expect(requireCreator(as(), "op")).rejects.toMatchObject({ code: "creator_program_required" });
    await requireCanWithdraw(as(), "op");
    expect((await members(as(), "suspended", undefined, 10)).items).toEqual([{ accountId: "op", status: "suspended", decidedAt: NOW, note: "fraud" }]);
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "op", kind: "creator_suspended", actorId: "", subjectId: "op" });
    await setSuspended(as(), "admin", "op", false, "appeal");
    expect(await status(as(), "op")).toBe("approved");
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "op", kind: "creator_reinstated", actorId: "", subjectId: "op" });
    // Only members can be removed
    await expect(setSuspended(as(), "admin", "fan", true, "x")).rejects.toMatchObject({ code: "conflict" });
  });

  it("pages members by decision time", async () => {
    env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at, decided_at) VALUES ('fan', 'approved', 0, 2)").run();
    const first = await members(as(), "approved", undefined, 1);
    expect(first.items.map((m) => m.accountId)).toEqual(["fan"]);
    const second = await members(as(), "approved", first.next!, 1);
    expect([second.items.map((m) => m.accountId), second.next]).toEqual([["op"], null]);
  });

  it("shows the cuts with their source, the payout fee, the hold and the networks", async () => {
    env.core.prepare("UPDATE accounts SET verified = 'gold' WHERE id = 'op'").run();
    env.commerce.prepare("INSERT INTO cut_overrides (account_id, category, pct, note, updated_by, updated_at) VALUES ('op', 'tip', 5, NULL, 'admin', 0)").run();
    const r = await rates(as(), "op");
    expect(r.cuts.tip).toEqual({ pct: 5, source: "override" });
    expect(r.cuts.message.source).toBe("gold");
    expect(r.gold).toBe(true);
    expect([r.payoutFeePct, r.payoutFeeOverride]).toEqual([CONFIG_DEFAULTS["payout.fee_pct"], false]);
    expect(r.hold).toEqual({ days: 30, reason: "first_payout" });
    expect(r.networks.map((n) => n.id)).toContain("tron");
    expect(r.heatPool).toEqual({ share: 45, goldShare: 45 });
    env.config["creator.heat_pool.enabled"] = false;
    expect((await rates(as(), "op")).heatPool).toBe(null);
  });
});

describe("creator agreement version", () => {
  it("is the version of the published agreement", () => {
    for (const locale of ["zh-CN", "en"]) {
      const md = readFileSync(new URL(`../../../i18n/src/legal/${locale}/creator-agreement.md`, import.meta.url), "utf8");
      expect(md.match(/^version: "([^"]+)"/m)?.[1]).toBe(CONFIG_DEFAULTS["creator.agreement_version"]);
    }
  });
});
