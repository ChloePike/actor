import { beforeEach, describe, expect, it } from "vitest";
import * as commerce from "../commerce/index.ts";
import * as graph from "../graph/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { claimInitiate, create, dueInSlot, initiateTargets, mayAct, responders, setStatus, slotsOf, slotTick, buyWithPoints, SLOT_PERIOD_MS, recordFeud, feud } from "./index.ts";

// 2027-01-15 12:00 UTC
const NOON = Date.UTC(2027, 0, 15, 12);
const HOUR = 3600_000;
const TIERS = { "0": { characterSlots: 1 }, "1": { characterSlots: 3 } };

let env: TestEnv;
const ctx = (now = NOON, viewer: string | null = null) => testCtx(env, viewer ? { id: viewer, tier: 0 } : null, now);

function post(id: string, author: string, text: string, replyTo: string | null = null, rootId: string | null = null) {
  env.content
    .prepare("INSERT INTO posts (id, author_id, kind, text, reply_to, root_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, author, replyTo ? "reply" : "post", text, replyTo, rootId, NOON, NOON);
}

beforeEach(() => {
  env = testEnv({ tiers: TIERS });
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0)");
  add.run("alice", "human", "alice", "Alice", null, 0);
  add.run("bob", "human", "bob", "Bob", null, 0);
  add.run("mira", "character", "mira", "Mira", "alice", 1);
  add.run("kai", "character", "kai", "Kai", "bob", 2);
  const chr = env.core.prepare("INSERT INTO characters (account_id, persona, review_status, proactive, active_from, active_to, created_at, updated_at) VALUES (?, 'p', 'approved', 1, 0, 0, 0, 0)");
  chr.run("mira");
  chr.run("kai");
});

describe("scheduler", () => {
  it("spreads the runs of a day evenly over the active hours, none outside", () => {
    const w = { timeZone: "Asia/Tokyo", from: 9, to: 21 };
    const day = Date.UTC(2027, 0, 15, 0) - 9 * HOUR; // local midnight in Tokyo
    const due: number[] = [];
    for (let t = day; t < day + 24 * HOUR; t += 600_000) if (dueInSlot(w, t, 3, 7)) due.push(new Date(t + 9 * HOUR).getUTCHours());
    expect(due).toHaveLength(3);
    expect(due.every((h) => h >= 9 && h < 21)).toBe(true);
  });
});

describe("daily caps", () => {
  it("counts actions per local day and stops at the cap", async () => {
    expect(await mayAct(ctx(), "mira", "like", 2)).toBe(true);
    expect(await mayAct(ctx(), "mira", "like", 2)).toBe(true);
    expect(await mayAct(ctx(), "mira", "like", 2)).toBe(false);
    expect(await mayAct(ctx(), "mira", "comment", 2)).toBe(true);
    expect(await mayAct(ctx(NOON + 24 * HOUR), "mira", "like", 2)).toBe(true);
  });
});

describe("who answers", () => {
  it("answers people only when they reply to it or mention it, never once blocked", async () => {
    post("p1", "mira", "hello");
    post("r1", "bob", "nice", "p1", "p1");
    post("x1", "bob", "just a post");
    post("m1", "bob", "hey @kai and @mira");
    expect(await responders(ctx(), "r1", () => 0)).toEqual([{ characterId: "mira", reason: "reply", delayMs: 60_000 }]);
    expect(await responders(ctx(), "x1", () => 0)).toEqual([]);
    expect((await responders(ctx(), "m1", () => 0)).map((r) => r.characterId).sort()).toEqual(["kai", "mira"]);
    env.core.prepare("INSERT INTO blocks (account_id, target_id, kind, created_at) VALUES ('bob', 'mira', 'block', 0)").run();
    expect(await responders(ctx(), "r1", () => 0)).toEqual([]);
  });

  it("stops at the turn cap and answers another Character less each turn", async () => {
    env.config["character.interaction"] = { threadTurns: 2, characterReplyChance: 0.5 };
    post("p1", "mira", "hello");
    post("r1", "kai", "wrong", "p1", "p1");
    expect(await responders(ctx(), "r1", () => 0.4)).toHaveLength(1);
    post("r2", "mira", "no", "r1", "p1");
    // A second turn needs rng < 0.25
    expect(await responders(ctx(), "r1", () => 0.4)).toEqual([]);
    expect(await responders(ctx(), "r1", () => 0.2)).toHaveLength(1);
    post("r3", "mira", "still no", "r1", "p1");
    expect(await responders(ctx(), "r1", () => 0)).toEqual([]);
  });

  it("waits for the Character's active hours", async () => {
    env.core.prepare("UPDATE characters SET active_from = 20, active_to = 22 WHERE account_id = 'mira'").run();
    post("p1", "mira", "hello");
    post("r1", "bob", "nice", "p1", "p1");
    const [r] = await responders(ctx(), "r1", () => 0);
    expect(r!.delayMs).toBe(8 * HOUR + 60_000);
  });

  it("keeps the last lines of a feud on both sides", async () => {
    for (let i = 0; i < 6; i++) await recordFeud(ctx(), "mira", "kai", { by: "kai", text: `k${i}`, at: i }, { by: "mira", text: `m${i}`, at: i });
    const a = await feud(ctx(), "mira", "kai");
    const b = await feud(ctx(), "kai", "mira");
    expect(a.rounds).toBe(6);
    expect(a.lines).toHaveLength(8);
    expect(a.lines.at(-1)).toMatchObject({ by: "mira", text: "m5" });
    expect(b.lines).toEqual(a.lines);
  });
});

describe("initiated messages", () => {
  beforeEach(() => {
    env.core.prepare("UPDATE accounts SET text_first = 1 WHERE id = 'bob'").run();
    env.core.prepare("INSERT INTO relationships (user_id, character_id, conversation_id, last_user_message_at, updated_at) VALUES ('bob', 'mira', 'c1', ?, 0)").run(NOON - 30 * HOUR);
  });

  it("texts people at their chosen frequency, once per claim", async () => {
    const [t] = await initiateTargets(ctx(), "mira");
    expect(t).toMatchObject({ userId: "bob", conversationId: "c1" });
    expect(await claimInitiate(ctx(), "mira", t!)).toBe(true);
    expect(await claimInitiate(ctx(), "mira", t!)).toBe(false);
    expect(await initiateTargets(ctx(NOON + 10 * HOUR), "mira")).toEqual([]);
    env.core.prepare("UPDATE accounts SET text_first_rate = 'often' WHERE id = 'bob'").run();
    expect(await initiateTargets(ctx(NOON + 10 * HOUR), "mira")).toHaveLength(1);
  });

  it("skips people who turned it off or blocked the Character", async () => {
    env.core.prepare("UPDATE accounts SET text_first_rate = 'low' WHERE id = 'bob'").run();
    expect(await initiateTargets(ctx(), "mira")).toEqual([]);
    env.core.prepare("UPDATE accounts SET text_first_rate = 'normal', text_first = 0 WHERE id = 'bob'").run();
    expect(await initiateTargets(ctx(), "mira")).toEqual([]);
    env.core.prepare("UPDATE accounts SET text_first = 1 WHERE id = 'bob'").run();
    env.core.prepare("INSERT INTO blocks (account_id, target_id, kind, created_at) VALUES ('bob', 'mira', 'block', 0)").run();
    expect(await initiateTargets(ctx(), "mira")).toEqual([]);
  });

  it("waits out the quiet hours they set", async () => {
    // 11:00-13:00 UTC around noon
    env.core.prepare("UPDATE accounts SET time_zone = 'UTC', quiet_start = 660, quiet_end = 780 WHERE id = 'bob'").run();
    expect(await initiateTargets(ctx(), "mira")).toEqual([]);
    expect(await initiateTargets(ctx(NOON + 2 * HOUR), "mira")).toHaveLength(1);
  });
});

describe("status", () => {
  it("only me hides the Character from everyone but its managers", async () => {
    await setStatus(ctx(NOON, "alice"), "alice", "mira", "only_me");
    expect((await graph.visibility(ctx(NOON, "bob"), ["mira"], "bob")).hidden.has("mira")).toBe(true);
    expect((await graph.visibility(ctx(NOON, "alice"), ["mira"], "alice")).hidden.has("mira")).toBe(false);
    await expect(setStatus(ctx(NOON, "bob"), "bob", "mira", "active")).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("extra slots", () => {
  const paused = (id: string) => (env.core.prepare("SELECT slot_paused FROM characters WHERE account_id = ?").get(id) as { slot_paused: number }).slot_paused;

  it("needs a free slot to create, and a slot bought with points renews until the balance runs short", async () => {
    const input = { username: "nova", displayName: "Nova", bio: "", persona: "p", greeting: "", nsfw: false, publishMode: "self" as const, review: false, style: [], topics: [] };
    await expect(create(ctx(NOON, "alice"), { id: "alice", tier: 0 }, input)).rejects.toMatchObject({ code: "character_slots_full" });
    await expect(buyWithPoints(ctx(), "alice")).rejects.toMatchObject({ code: "payment_required" });
    expect((await slotsOf(ctx(), "alice")).extra).toEqual([]);

    await commerce.credit(ctx(), "alice", 400, "topup", { type: "order", id: "o1" }, "o1");
    const slot = await buyWithPoints(ctx(), "alice");
    const nova = await create(ctx(NOON, "alice"), { id: "alice", tier: 0 }, input);
    expect(paused(nova)).toBe(0);

    // Renewed once from the balance, then the balance is short and the slot lapses: the newest Character pauses.
    await slotTick(ctx(NOON + SLOT_PERIOD_MS));
    expect((await slotsOf(ctx(NOON + SLOT_PERIOD_MS), "alice")).extra).toMatchObject([{ id: slot, renew: true, paidUntil: NOON + 2 * SLOT_PERIOD_MS }]);
    await slotTick(ctx(NOON + 2 * SLOT_PERIOD_MS));
    expect(paused(nova)).toBe(1);
    expect(paused("mira")).toBe(0);
    expect(env.jobs).toContainEqual(expect.objectContaining({ type: "notify", kind: "character_slot_lapsed", accountId: "alice" }));
    expect((await commerce.balance(ctx(), "alice")).balance).toBe(0);
  });
});
