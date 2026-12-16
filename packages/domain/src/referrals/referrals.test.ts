import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { newId } from "@app/core";
import { adminStats, attach, codeOf, invites, subscribed } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
const ctx = (now = NOW): Ctx => testCtx(env, null, now);
const balance = (id: string) => (env.commerce.prepare("SELECT balance FROM points_balance WHERE account_id = ?").get(id) as { balance: number } | undefined)?.balance ?? 0;
const add = (id: string, kind = "human") =>
  env.core.prepare("INSERT INTO accounts (id, kind, username, created_at, updated_at) VALUES (?, ?, ?, 0, 0)").run(id, kind, id);

beforeEach(() => {
  env = testEnv({ "invite.signup_points": 100, "invite.subscribe_points": 300, "invite.monthly_cap": 2, "invite.per_ip_daily": 5 });
  for (const id of ["ann", "b1", "b2", "b3", "b4"]) add(id);
  add("mira", "character");
});

describe("referrals", () => {
  it("keeps one code per account and pays both sides once", async () => {
    const code = await codeOf(ctx(), "ann");
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{7}$/);
    expect(await codeOf(ctx(), "ann")).toBe(code);
    expect(await attach(ctx(), "b1", code.toLowerCase(), "ip1")).toBe("joined");
    expect(await attach(ctx(), "b1", code, "ip1")).toBeNull();
    expect([balance("ann"), balance("b1")]).toEqual([100, 100]);
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "ann", kind: "invite_reward", actorId: "b1", subjectId: "b1" });

    await subscribed(ctx(), "b1");
    await subscribed(ctx(), "b1");
    expect(balance("ann")).toBe(400);
    const v = await invites(ctx(), "ann", undefined, 10);
    expect(v).toMatchObject({ code, invited: 1, earned: 400 });
    expect(v.items[0]).toMatchObject({ status: "subscribed", points: 400 });
  });

  it("records sign-ups past the monthly and per-network caps as capped, without rewards", async () => {
    const code = await codeOf(ctx(), "ann");
    await attach(ctx(), "b1", code, "a");
    await attach(ctx(), "b2", code, "b");
    expect(await attach(ctx(), "b3", code, "c")).toBe("capped");
    await subscribed(ctx(), "b3");
    expect(balance("ann")).toBe(200);
    expect(balance("b3")).toBe(0);

    env.config["invite.monthly_cap"] = 100;
    env.config["invite.per_ip_daily"] = 2;
    expect(await attach(ctx(), "b4", code, "a")).toBe("joined");
    env.core.prepare("DELETE FROM referrals WHERE invitee_id = 'b4'").run();
    env.core.prepare("UPDATE referrals SET ip_hash = 'a'").run();
    expect(await attach(ctx(), "b4", code, "a")).toBe("capped");
  });

  it("ignores self-invites, unknown codes and Character inviters", async () => {
    const code = await codeOf(ctx(), "ann");
    expect(await attach(ctx(), "ann", code, null)).toBeNull();
    expect(await attach(ctx(), "b1", "NOPE", null)).toBeNull();
    expect(await attach(ctx(), "b1", await codeOf(ctx(), "mira"), null)).toBeNull();
  });

  it("counts this month's invited sign-ups, subscriptions, capped ones and rewards paid", async () => {
    const code = await codeOf(ctx(), "ann");
    // Invitees are accounts with time-ordered ids; one from last month stays out
    const ids = [newId(NOW - 40 * 86_400_000), newId(NOW), newId(NOW + 1), newId(NOW + 2)];
    for (const id of ids) add(id);
    for (const [i, id] of ids.entries()) await attach(ctx(NOW + i), id, code, `ip${i}`);
    await subscribed(ctx(), ids[1]!);
    env.core.prepare("INSERT INTO stats_daily (day, metric, value) VALUES (?, 'points:invite_reward', 900)").run(new Date(NOW).toISOString().slice(0, 10));
    expect(await adminStats(ctx())).toEqual({ joined: 3, subscribed: 1, capped: 2, rewardPoints: 900 });
  });
});
