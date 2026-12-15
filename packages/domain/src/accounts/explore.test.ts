import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import * as drama from "../drama/index.ts";
import * as graph from "../graph/index.ts";
import * as stories from "../stories/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { displayBigrams, indexForSearch, popularCharacters, risingAccounts, risingCharacters, search } from "./index.ts";

const DAY = 86_400_000;
const NOW = 20_000 * DAY + 3_600_000;
// CJK names are built from code points: the repository keeps CJK text out of source files.
const cjk = (...cps: number[]) => String.fromCodePoint(...cps);

let env: TestEnv;
const ctx = (viewer: string | null, now = NOW): Ctx => testCtx(env, viewer ? { id: viewer, tier: 0 } : null, now);

function account(id: string, kind: "human" | "character", opts: { name?: string; followers?: number; isPrivate?: boolean } = {}) {
  env.core
    .prepare("INSERT INTO accounts (id, kind, username, display_name, followers, is_private, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)")
    .run(id, kind, id, opts.name ?? id, opts.followers ?? 0, opts.isPrivate ? 1 : 0);
  if (kind === "character") env.core.prepare("INSERT INTO characters (account_id, review_status, created_at, updated_at) VALUES (?, 'approved', 0, 0)").run(id);
}

beforeEach(() => {
  env = testEnv();
  for (const h of ["h1", "h2", "h3", "viewer"]) account(h, "human");
  account("mira", "character", { followers: 100 });
  account("noa", "character", { followers: 50 });
  account("juno", "character", { followers: 10 });
  account("shy", "character", { followers: 500, isPrivate: true });
});

const ids = (items: Array<{ id: string }>) => items.map((a) => a.id);

describe("Characters growth ranking", () => {
  it("ranks by net new followers in the window and drops days outside it", async () => {
    // Old follows fall out of the window.
    await graph.follow(ctx("h1", NOW - 10 * DAY), "h1", "mira");
    await graph.follow(ctx("h2", NOW - 10 * DAY), "h2", "mira");
    for (const h of ["h1", "h2", "h3"]) await graph.follow(ctx(h), h, "juno");
    await graph.follow(ctx("h1"), "h1", "noa");
    await graph.follow(ctx("h2"), "h2", "noa");
    await graph.unfollow(ctx("h2"), "h2", "noa");
    await graph.follow(ctx("h1"), "h1", "h2");
    await graph.refreshGrowth(ctx(null));
    const page = await risingCharacters(ctx(null), undefined, 10);
    expect(page.items.map((a) => [a.id, a.growth])).toEqual([["juno", 3], ["noa", 1]]);
    expect(env.core.prepare("SELECT COUNT(*) AS n FROM follow_days WHERE day <= ?").get(Math.floor(NOW / DAY) - graph.GROWTH_DAYS)).toEqual({ n: 0 });
    // People are ranked separately.
    expect((await risingAccounts(ctx(null), "human", undefined, 10)).items.map((a) => [a.id, a.growth])).toEqual([["h2", 1]]);
  });

  it("counts a block as a lost follower and pages with a cursor", async () => {
    for (const h of ["h1", "h2"]) await graph.follow(ctx(h), h, "juno");
    await graph.follow(ctx("h1"), "h1", "noa");
    await graph.block(ctx("juno"), "juno", "h2", "block");
    await graph.refreshGrowth(ctx(null));
    const first = await risingCharacters(ctx(null), undefined, 1);
    expect(ids(first.items)).toHaveLength(1);
    const second = await risingCharacters(ctx(null), first.next!, 1);
    expect([...ids(first.items), ...ids(second.items)].sort()).toEqual(["juno", "noa"]);
    expect(second.items.every((a) => a.growth === 1)).toBe(true);
  });

  it("leaves out private Characters and Characters that blocked the viewer", async () => {
    for (const h of ["h1", "h2"]) await graph.follow(ctx(h), h, "shy");
    await graph.answerFollowRequest(ctx("shy"), "shy", "shy", "h1", true);
    await graph.follow(ctx("h1"), "h1", "juno");
    await graph.follow(ctx("h1"), "h1", "noa");
    await graph.block(ctx("noa"), "noa", "viewer", "block");
    await graph.refreshGrowth(ctx(null));
    expect(env.core.prepare("SELECT growth FROM account_growth WHERE period = 'week' AND account_id = 'shy'").get()).toEqual({ growth: 1 });
    expect(ids((await risingCharacters(ctx("viewer"), undefined, 10)).items)).toEqual(["juno"]);
    expect(ids((await risingCharacters(ctx(null), undefined, 10)).items).sort()).toEqual(["juno", "noa"]);
  });
});

describe("Characters by followers", () => {
  it("leaves out private Characters and those that blocked or were muted by the viewer", async () => {
    await graph.block(ctx("mira"), "mira", "viewer", "block");
    await graph.block(ctx("viewer"), "viewer", "juno", "mute");
    expect(ids((await popularCharacters(ctx("viewer"), undefined, 10)).items)).toEqual(["noa"]);
    expect(ids((await popularCharacters(ctx(null), undefined, 10)).items)).toEqual(["mira", "noa", "juno"]);
  });
});

describe("short display-name search", () => {
  it("matches 1-2 character inputs by display-name prefix on the index", async () => {
    const name = cjk(0x6797, 0x590f);
    account("lin", "human", { name });
    account("lina", "human", { name: `${name}${cjk(0x5929)}` });
    account("other", "human", { name: cjk(0x590f, 0x6797) });
    expect(ids(await search(ctx(null), name, undefined, 10))).toEqual(["lin", "lina"]);
    expect(ids(await search(ctx(null), cjk(0x6797), undefined, 10))).toEqual(["lin", "lina"]);
    expect(ids(await search(ctx(null), cjk(0x6797), "character", 10))).toEqual([]);
    await graph.block(ctx("lina"), "lina", "viewer", "block");
    expect(ids(await search(ctx("viewer"), name, undefined, 10))).toEqual(["lin"]);
    const plan = env.core.prepare("EXPLAIN QUERY PLAN SELECT id FROM accounts a INDEXED BY accounts_display_prefix WHERE lower(a.display_name) >= ? AND lower(a.display_name) < ? AND a.status = 'active'").all("a", "b");
    expect(JSON.stringify(plan)).toContain("accounts_display_prefix");
  });

  it("folds ASCII case and merges username and display-name prefixes", async () => {
    account("mo", "human", { name: "Zed" });
    account("zz", "human", { name: "Moon" });
    expect(ids(await search(ctx(null), "MO", undefined, 10))).toEqual(["mo", "zz"]);
    expect(ids(await search(ctx(null), "@mo", undefined, 10))).toEqual(["mo"]);
  });
});

describe("2-character search inside display names", () => {
  // A 3-character CJK full name; searching its 2-character given name is not a prefix match.
  const full = cjk(0x738b, 0x5c0f, 0x660e);
  const given = cjk(0x5c0f, 0x660e);

  it("indexes non-ASCII bigrams only", () => {
    expect(displayBigrams(full)).toEqual([cjk(0x738b, 0x5c0f), given]);
    expect(displayBigrams(`Kim ${given}!`)).toEqual([given]);
    expect(displayBigrams("Kim")).toEqual([]);
  });

  it("finds a given name inside the full name, re-checks status and filters, and keeps prefix hits first", async () => {
    account("wang", "human", { name: full, followers: 5 });
    account("xiao", "human", { name: `${given}${cjk(0x5929)}` });
    account("kim", "human", { name: "Kim" });
    for (const id of ["wang", "xiao", "kim"]) await indexForSearch(ctx(null), id);
    expect(ids(await search(ctx(null), given, undefined, 10))).toEqual(["xiao", "wang"]);
    expect(ids(await search(ctx(null), given, "character", 10))).toEqual([]);
    // ASCII stays prefix-only.
    expect(ids(await search(ctx(null), "im", undefined, 10))).toEqual([]);

    await graph.block(ctx("wang"), "wang", "viewer", "block");
    expect(ids(await search(ctx("viewer"), given, undefined, 10))).toEqual(["xiao"]);

    // A rename drops the old grams; a suspended account is dropped even before it is reindexed.
    env.core.prepare("UPDATE accounts SET status = 'suspended' WHERE id = 'xiao'").run();
    expect(ids(await search(ctx(null), given, undefined, 10))).toEqual(["wang"]);
    env.core.prepare("UPDATE accounts SET display_name = 'Wang' WHERE id = 'wang'").run();
    await indexForSearch(ctx(null), "wang");
    await indexForSearch(ctx(null), "xiao");
    expect(env.content.prepare("SELECT COUNT(*) AS n FROM accounts_bigrams").get()).toEqual({ n: 0 });
    const plan = env.content.prepare("EXPLAIN QUERY PLAN SELECT account_rowid FROM accounts_bigrams WHERE gram = ? LIMIT 200").all(given);
    expect(JSON.stringify(plan)).toContain("PRIMARY KEY");
  });
});

describe("Explore visibility of drama and Stories", () => {
  it("drops series whose lead is private or blocked the viewer", async () => {
    const add = env.content.prepare("INSERT INTO series (id, lead_id, owner_id, title, episodes, score, created_at, updated_at) VALUES (?, ?, 'o', ?, 1, ?, 0, 0)");
    add.run("s1", "mira", "one", 3);
    add.run("s2", "shy", "two", 2);
    add.run("s3", "noa", "three", 1);
    await graph.block(ctx("noa"), "noa", "viewer", "block");
    expect(ids((await drama.ranking(ctx(null), undefined, 10)).items)).toEqual(["s1", "s3"]);
    expect(ids((await drama.ranking(ctx("viewer"), undefined, 10)).items)).toEqual(["s1"]);
    expect(await drama.series(ctx("viewer"), "s3")).toBeNull();
  });

  it("leaves accounts that blocked or were muted by the viewer out of the Story bar", async () => {
    const add = env.content.prepare("INSERT INTO stories (id, author_id, media, expires_at, created_at) VALUES (?, ?, '{}', ?, 0)");
    for (const a of ["mira", "noa", "juno"]) add.run(`st-${a}`, a, NOW + DAY);
    await graph.block(ctx("noa"), "noa", "viewer", "block");
    await graph.block(ctx("viewer"), "viewer", "juno", "mute");
    const rings = await stories.rings(ctx("viewer"), ["mira", "noa", "juno"]);
    expect(rings.map((r) => r.account.id)).toEqual(["mira"]);
  });
});
