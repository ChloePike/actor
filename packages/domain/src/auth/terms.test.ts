import { beforeEach, describe, expect, it } from "vitest";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { completeSignup } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;

const ctx = () => testCtx(env, { id: "a1", tier: 0 }, NOW);
const row = () => env.core.prepare("SELECT terms_version, terms_accepted_at FROM accounts WHERE id = 'a1'").get() as { terms_version: string | null; terms_accepted_at: number | null };
const signup = (termsVersion: string | null) => completeSignup(ctx(), "a1", { username: "alice", displayName: "Alice", birthday: "1990-01-01", locale: "en", termsVersion });

beforeEach(() => {
  env = testEnv();
  env.core.prepare("INSERT INTO accounts (id, kind, status, created_at, updated_at) VALUES ('a1', 'human', 'pending', 0, 0)").run();
});

describe("terms acceptance at sign-up", () => {
  it("stores the accepted version and when", async () => {
    expect(await signup("2026-12-15")).toBe(true);
    expect(row()).toEqual({ terms_version: "2026-12-15", terms_accepted_at: NOW });
  });

  it("leaves both unset when no current version was accepted", async () => {
    await signup(null);
    expect(row()).toEqual({ terms_version: null, terms_accepted_at: null });
  });

  it("does not change them on a repeated sign-up call", async () => {
    await signup("2026-12-15");
    expect(await signup("2027-01-01")).toBe(false);
    expect(row().terms_version).toBe("2026-12-15");
  });
});
