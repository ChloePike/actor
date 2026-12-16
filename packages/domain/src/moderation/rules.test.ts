import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { checkRate, type RateLimiter } from "./limits.ts";
import { penalize, recordTakedown, standing } from "./penalties.ts";
import { spamLabels, spamScore } from "./spam.ts";
import { CONFIG_DEFAULTS } from "../config/index.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
let env: TestEnv;
let restricted: Map<string, number | null>;
let hits: Map<string, number[]>;

/** Same contract as the UserHub's rate table */
const limiter: RateLimiter = {
  async hit(id, action, l, now) {
    const key = `${id}:${action}`;
    const list = (hits.get(key) ?? []).filter((t) => t > now - l.windowMs);
    const r = restricted.get(id);
    const max = r && r > now ? l.restrictedMax : l.max;
    if (list.length >= max) return false;
    hits.set(key, [...list, now]);
    return true;
  },
  async restrict(id, until) {
    restricted.set(id, until);
  },
};
const ctx = (now = NOW): Ctx => ({ ...testCtx(env, null, now), rate: limiter });

beforeEach(() => {
  env = testEnv({ "antispam.limits": { post: { max: 10, minutes: 60 } }, "antispam.restricted_factor": 0.2 });
  restricted = new Map();
  hits = new Map();
  env.core.prepare("INSERT INTO accounts (id, kind, username, created_at, updated_at) VALUES ('ann', 'human', 'ann', 0, 0)").run();
});

describe("rate limits and penalties", () => {
  it("limits actions per window and tightens them while restricted", async () => {
    for (let i = 0; i < 10; i++) await checkRate(ctx(), "ann", "post");
    await expect(checkRate(ctx(), "ann", "post")).rejects.toMatchObject({ code: "rate_limited" });
    await checkRate(ctx(), "ann", "follow"); // no limit configured
    await checkRate(ctx(NOW + 61 * 60_000), "ann", "post");

    const { restrictedUntil } = await penalize(ctx(), "staff", "ann", { kind: "restrict", reason: "spam", hours: 2 });
    expect(restrictedUntil).toBe(NOW + 2 * HOUR);
    hits.clear();
    await checkRate(ctx(), "ann", "post");
    await checkRate(ctx(), "ann", "post");
    await expect(checkRate(ctx(), "ann", "post")).rejects.toMatchObject({ code: "rate_limited" });
    // A shorter restriction never cuts a longer one
    expect((await penalize(ctx(), "staff", "ann", { kind: "restrict", reason: "spam", hours: 1 })).restrictedUntil).toBe(NOW + 2 * HOUR);
    await penalize(ctx(), "staff", "ann", { kind: "lift", reason: "other" });
    expect(restricted.get("ann")).toBeNull();
    await expect(penalize(ctx(), "staff", "ann", { kind: "lift", reason: "other" })).rejects.toMatchObject({ code: "conflict" });

    const s = await standing(ctx(), "ann", undefined, 10);
    expect(s.restrictedUntil).toBeNull();
    expect(s.items.map((p) => p.kind).sort()).toEqual(["lift", "restrict", "restrict"]);
    expect(env.jobs.filter((j) => j.type === "notify").map((j) => (j as { kind: string }).kind)).toContain("penalty_restrict");
  });

  it("restricts an account automatically after repeated spam takedowns in a day", async () => {
    const block = (reason: string, actorId: string | null = null) => recordTakedown(ctx(), "ann", { reason, subject: "post", subjectId: "p", actorId });
    await block("spam");
    await block("hate");
    await block("spam");
    // Staff takedowns for spam do not count toward the automatic limit
    await block("spam", "staff");
    expect(restricted.has("ann")).toBe(false);
    await block("spam");
    expect(restricted.get("ann")).toBe(NOW + 24 * HOUR);
  });
});

describe("spam text check", () => {
  const rules = { ...CONFIG_DEFAULTS["antispam.text"], terms: ["free followers"], domains: ["spam.example"] };
  it("scores links, listed domains, phrases and repetition", () => {
    expect(spamScore("Nice photo of the beach today", rules)).toBe(0);
    expect(spamScore("see https://a.com https://b.com https://c.com", rules)).toBe(1);
    expect(spamScore("go to https://shop.spam.example/x", rules)).toBe(1);
    expect(spamScore("FREE FOLLOWERS here", rules)).toBe(0.5);
    expect(spamScore("buy buy buy buy buy buy buy now", rules)).toBe(0.5);
  });
  it("scores phone numbers, e-mail addresses and contact handles", () => {
    expect(spamScore("call me on +44 7700 900123 tonight", rules)).toBe(1);
    expect(spamScore("mail hello@shop.example for details", rules)).toBe(1);
    expect(spamScore("WeChat: abc_12345", rules)).toBe(1);
    expect(spamScore("telegram @promo_king", rules)).toBe(1);
    expect(spamScore("add me on telegram", rules)).toBe(0.5);
    expect(spamScore("\u52a0\u6211\u5fae\u4fe1 abc12345", rules)).toBe(1);
    expect(spamScore("on 2026-12-16 we met 3 people at line 5", rules)).toBe(0);
    expect(spamScore("call me", { ...rules, contactWeight: 0 })).toBe(0);
  });
  it("labels text at the threshold", async () => {
    env.config["antispam.text"] = { terms: ["free followers"], termWeight: 1 };
    expect(await spamLabels(ctx(), "get free followers")).toEqual(["spam"]);
    expect(await spamLabels(ctx(), "hello")).toEqual([]);
  });
});
