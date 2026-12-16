import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { adminStats, adminStop, cancel, create, list, settle, spentFor, view } from "./index.ts";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
let env: TestEnv;
const as = (id: string, now = NOW): Ctx => testCtx(env, { id, tier: 0 }, now);
const balanceOf = (id: string) => (env.commerce.prepare("SELECT balance FROM points_balance WHERE account_id = ?").get(id) as { balance: number }).balance;
const post = (id: string, author: string, o: { nsfw?: boolean; visibility?: string; kind?: string } = {}) =>
  env.content
    .prepare("INSERT INTO posts (id, author_id, kind, text, nsfw, visibility, likes, created_at, updated_at) VALUES (?, ?, ?, 'hello', ?, ?, 4, ?, ?)")
    .run(id, author, o.kind ?? "post", o.nsfw ? 1 : 0, o.visibility ?? "public", NOW, NOW);
/** What CounterShard does with "b:<postId>:<day>" deltas */
const serve = (postId: string, n: number, day = "2027-01-15") => {
  env.commerce.prepare("INSERT INTO boost_daily (boost_id, day, impressions) SELECT id, ?, ? FROM boosts WHERE post_id = ? AND status = 'active' ON CONFLICT(boost_id, day) DO UPDATE SET impressions = impressions + excluded.impressions").run(day, n, postId);
  env.commerce.prepare("UPDATE boosts SET served = served + ? WHERE post_id = ? AND status = 'active'").run(n, postId);
};
const boostUntil = (postId: string) => (env.content.prepare("SELECT boost_until FROM posts WHERE id = ?").get(postId) as { boost_until: number | null }).boost_until;

beforeEach(() => {
  env = testEnv();
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, followers, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)");
  add.run("chloe", "human", "chloe", "Chloe", null, 10);
  add.run("mira", "character", "mira", "Mira", "chloe", 50);
  add.run("other", "human", "other", "Other", null, 0);
  env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES ('chloe', 1000, 0)").run();
  post("p1", "chloe");
});

describe("boost", () => {
  it("buys impressions at the configured price and marks the post promoted until the run ends", async () => {
    const b = await create(as("chloe"), "chloe", { postId: "p1", points: 500, days: 3 }, "k1");
    expect(b).toMatchObject({ budget: 500, impressions: 2500, served: 0, spent: 0, status: "active", endsAt: NOW + 3 * DAY });
    expect(balanceOf("chloe")).toBe(500);
    expect(boostUntil("p1")).toBe(NOW + 3 * DAY);
    // A retry with the same key returns the same boost and charges nothing more
    expect((await create(as("chloe"), "chloe", { postId: "p1", points: 500, days: 3 }, "k1")).id).toBe(b.id);
    expect(balanceOf("chloe")).toBe(500);
    // One running boost per post
    await expect(create(as("chloe"), "chloe", { postId: "p1", points: 100, days: 1 }, "k2")).rejects.toMatchObject({ code: "conflict" });
  });

  it("ends when the impressions are served and keeps the whole budget", async () => {
    const b = await create(as("chloe"), "chloe", { postId: "p1", points: 100, days: 1 }, "k");
    serve("p1", 300);
    serve("p1", 250, "2027-01-16");
    expect(await settle(as("chloe", NOW + 60_000))).toBe(1);
    const v = await view(as("chloe"), "chloe", b.id);
    expect(v).toMatchObject({ status: "completed", served: 550, spent: 100 });
    expect(v.daily).toEqual([{ day: "2027-01-15", impressions: 300 }, { day: "2027-01-16", impressions: 250 }]);
    expect(balanceOf("chloe")).toBe(900);
    expect(boostUntil("p1")).toBeNull();
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "chloe", kind: "boost_ended", actorId: "", subjectId: b.id });
    // Impressions after the end no longer count
    serve("p1", 10);
    expect((await view(as("chloe"), "chloe", b.id)).served).toBe(550);
  });

  it("refunds the unserved part on cancel and when time runs out, once", async () => {
    const a = await create(as("chloe"), "chloe", { postId: "p1", points: 200, days: 1 }, "a");
    serve("p1", 250);
    const canceled = await cancel(as("chloe"), "chloe", a.id);
    expect(canceled).toMatchObject({ status: "canceled", spent: 50 });
    expect(balanceOf("chloe")).toBe(950);
    await expect(cancel(as("chloe"), "chloe", a.id)).rejects.toMatchObject({ code: "conflict" });
    expect(await settle(as("chloe", NOW + 2 * DAY))).toBe(0);
    expect(balanceOf("chloe")).toBe(950);

    // Created later, so it lists first
    const b = await create(as("chloe", NOW + 1000), "chloe", { postId: "p1", points: 100, days: 1 }, "b");
    serve("p1", 101);
    expect(await settle(as("chloe", NOW + 1000 + DAY))).toBe(1);
    expect((await view(as("chloe"), "chloe", b.id)).spent).toBe(21);
    expect(balanceOf("chloe")).toBe(929);
    expect((await list(as("chloe"), "chloe", undefined, 10)).items.map((x) => x.id)).toEqual([b.id, a.id]);
  });

  it("lets staff stop a running boost with the refund of a cancel, and counts today's delivery", async () => {
    const a = await create(as("chloe"), "chloe", { postId: "p1", points: 200, days: 1 }, "a");
    serve("p1", 250, new Date(NOW).toISOString().slice(0, 10));
    expect(await adminStats(as("staff"))).toMatchObject({ active: 1, servedToday: 250, spentToday: 50 });
    await adminStop(as("staff"), a.id);
    expect(await view(as("chloe"), "chloe", a.id)).toMatchObject({ status: "canceled", spent: 50 });
    expect(balanceOf("chloe")).toBe(950);
    await expect(adminStop(as("staff"), a.id)).rejects.toMatchObject({ code: "conflict" });
    expect((await adminStats(as("staff"))).active).toBe(0);
  });

  it("boosts a Character's post for its operator, and refuses what may not be promoted", async () => {
    post("m1", "mira");
    expect((await create(as("chloe"), "chloe", { postId: "m1", points: 100, days: 1 }, "m")).postId).toBe("m1");
    await expect(create(as("other"), "other", { postId: "p1", points: 100, days: 1 }, "o")).rejects.toMatchObject({ code: "forbidden" });
    post("nsfw", "chloe", { nsfw: true });
    post("followers", "chloe", { visibility: "followers" });
    for (const id of ["nsfw", "followers"]) await expect(create(as("chloe"), "chloe", { postId: id, points: 100, days: 1 }, id)).rejects.toMatchObject({ code: "boost_not_eligible" });
    await expect(create(as("chloe"), "chloe", { postId: "p1", points: 50, days: 1 }, "small")).rejects.toMatchObject({ code: "bad_request" });
    await expect(create(as("chloe"), "chloe", { postId: "p1", points: 2000, days: 1 }, "poor")).rejects.toMatchObject({ code: "payment_required" });
  });

  it("keeps the goal and reports views and new chats since the start", async () => {
    post("m1", "mira");
    env.content.prepare("UPDATE posts SET views = 40 WHERE id = 'm1'").run();
    const b = await create(as("chloe"), "chloe", { postId: "m1", points: 100, days: 1, goal: "chats" }, "g");
    expect(b.goal).toBe("chats");
    expect((await create(as("chloe"), "chloe", { postId: "p1", points: 100, days: 1 }, "d")).goal).toBe("views");
    env.content.prepare("UPDATE posts SET views = 65 WHERE id = 'm1'").run();
    // What CounterShard does with "m:<accountId>" deltas: only the author's running boost counts them
    const chats = (accountId: string, n: number) => env.commerce.prepare("UPDATE boosts INDEXED BY boosts_author SET chats = chats + ? WHERE author_id = ? AND status = 'active'").run(n, accountId);
    chats("mira", 2);
    chats("chloe", 1);
    expect((await view(as("chloe"), "chloe", b.id)).results).toMatchObject({ views: 25, chats: 2 });
    await cancel(as("chloe"), "chloe", b.id);
    chats("mira", 5);
    expect((await view(as("chloe"), "chloe", b.id)).results.chats).toBe(2);
  });

  it("charges pro rata, rounded up, never above the budget", () => {
    expect(spentFor({ budget: 100, impressions: 500, served: 1 })).toBe(1);
    expect(spentFor({ budget: 100, impressions: 500, served: 9999 })).toBe(100);
  });
});
