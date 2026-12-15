import { describe, expect, it } from "vitest";
import { balance, adminGrant } from "../commerce/index.ts";
import { testCtx, testEnv } from "../testing/index.ts";
import { assertUsernameFree, release, reserve, setStaffRole, usernameAvailable } from "./index.ts";

const NOW = 1_800_000_000_000;

describe("reserved usernames", () => {
  it("blocks sign-up and changes, but not staff-made official Characters", async () => {
    const ctx = testCtx(testEnv(), null, NOW);
    await reserve(ctx, "staff", "support", null);
    expect(await usernameAvailable(ctx, "support")).toBe(false);
    await expect(assertUsernameFree(ctx, "support")).rejects.toMatchObject({ code: "username_reserved" });
    await expect(assertUsernameFree(ctx, "support", { allowReserved: true })).resolves.toBeUndefined();
    await release(ctx, "support");
    expect(await usernameAvailable(ctx, "support")).toBe(true);
  });
});

describe("staff roles", () => {
  it("refuses a change to one's own role", async () => {
    const env = testEnv();
    env.core.prepare("INSERT INTO accounts (id, kind, username, status, role, created_at, updated_at) VALUES ('s1', 'human', 'staffer', 'active', 'admin', 0, 0)").run();
    await expect(setStaffRole(testCtx(env, null, NOW), "s1", "s1", null)).rejects.toThrow();
  });
});

describe("admin points grant", () => {
  it("applies once per idempotency key", async () => {
    const env = testEnv();
    env.core.prepare("INSERT INTO accounts (id, kind, username, status, created_at, updated_at) VALUES ('u1', 'human', 'user', 'active', 0, 0)").run();
    const ctx = testCtx(env, null, NOW);
    await adminGrant(ctx, "staff", "u1", 300, "k1");
    await adminGrant(ctx, "staff", "u1", 300, "k1");
    expect((await balance(ctx, "u1")).balance).toBe(300);
    await adminGrant(ctx, "staff", "u1", -100, "k2");
    expect((await balance(ctx, "u1")).balance).toBe(200);
  });
});
