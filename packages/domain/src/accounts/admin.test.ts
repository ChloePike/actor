import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { DbSessions } from "@app/core";
import { MIGRATION_DIRS } from "@app/db";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { adminSearch } from "./index.ts";

let core: DatabaseSync;

function ctx(): Ctx {
  const db = {
    prepare: (sql: string) => {
      let params: SQLInputValue[] = [];
      const s = {
        bind: (...p: unknown[]) => ((params = p as SQLInputValue[]), s),
        first: async () => (core.prepare(sql).get(...params) as unknown) ?? null,
        all: async () => ({ results: core.prepare(sql).all(...params) }),
      };
      return s;
    },
  };
  return { db: { get: () => db, primary: () => db } as unknown as DbSessions } as Ctx;
}

const names = (p: { items: Array<{ username: string | null }> }) => p.items.map((a) => a.username);

beforeEach(() => {
  core = new DatabaseSync(":memory:");
  const dir = new URL("../../../db/", import.meta.url).pathname + MIGRATION_DIRS.core;
  for (const f of readdirSync(dir).sort()) core.exec(readFileSync(`${dir}/${f}`, "utf8"));
  const add = core.prepare("INSERT INTO accounts (id, kind, username, status, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)");
  add.run("a1", "human", "anna", "active");
  add.run("a2", "human", "annie", "suspended");
  add.run("a3", "character", "annabel", "active");
  add.run("a4", "human", "bob", "active");
  core.prepare("INSERT INTO identities (provider, subject, account_id, email, created_at) VALUES ('google', 'g-1', 'a4', 'bob@example.com', 0)").run();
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
});
