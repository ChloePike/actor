import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { accountsCsv, adminSearch } from "./index.ts";

let env: TestEnv;
const ctx = (): Ctx => testCtx(env, null, 1_000);

const names = (p: { items: Array<{ username: string | null }> }) => p.items.map((a) => a.username);

beforeEach(() => {
  env = testEnv();
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, status, owner_id, tier, verified, restricted_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0)");
  add.run("a1", "human", "anna", "active", null, 2, null, null);
  add.run("a2", "human", "annie", "suspended", null, 0, "gold", 5_000);
  add.run("a3", "character", "annabel", "active", "a1", 0, null, null);
  add.run("a4", "human", "bob", "active", null, 0, null, 500);
  env.core.prepare("INSERT INTO identities (provider, subject, account_id, email, created_at) VALUES ('google', 'g-1', 'a4', 'bob@example.com', 0)").run();
  env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES ('a1', 286, 0)").run();
});

describe("admin account search", () => {
  it("pages by username prefix and applies filters", async () => {
    const first = await adminSearch(ctx(), { q: "@ANN" }, 2);
    expect(names(first)).toEqual(["anna", "annabel"]);
    expect(names(await adminSearch(ctx(), { q: "ann", cursor: first.next! }, 2))).toEqual(["annie"]);
    expect(names(await adminSearch(ctx(), { q: "ann", kind: "character" }, 10))).toEqual(["annabel"]);
  });

  it("finds an account by exact ID or by sign-in email", async () => {
    expect(names(await adminSearch(ctx(), { q: "a4" }, 10))).toEqual(["bob"]);
    expect(names(await adminSearch(ctx(), { q: "Bob@Example.com" }, 10))).toEqual(["bob"]);
  });

  it("lists newest first without a query", async () => {
    const page = await adminSearch(ctx(), { status: "active" }, 2);
    expect(names(page)).toEqual(["bob", "annabel"]);
    expect(names(await adminSearch(ctx(), { status: "active", cursor: page.next! }, 2))).toEqual(["anna"]);
  });

  it("filters Blue, gold and restricted accounts, with points and owned Characters", async () => {
    expect((await adminSearch(ctx(), { flag: "blue" }, 10)).items).toMatchObject([{ username: "anna", points: 286, characters: 1 }]);
    expect(names(await adminSearch(ctx(), { flag: "gold" }, 10))).toEqual(["annie"]);
    expect(names(await adminSearch(ctx(), { flag: "restricted" }, 10))).toEqual(["annie"]);
    let csv = "";
    for await (const chunk of accountsCsv(ctx(), { flag: "blue" }, 10)) csv += chunk;
    expect(csv.split("\n")[1]).toBe("a1,anna,,human,2,,active,0,286,1,1970-01-01T00:00:00.000Z");
  });
});
