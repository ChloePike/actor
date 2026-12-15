import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { digest, plan, quietUntil, setQuietHours, subscribe } from "./index.ts";

// 2027-01-15 23:30 in Shanghai (UTC+8)
const NIGHT = Date.UTC(2027, 0, 15, 15, 30);
let env: TestEnv;
const ctx = (now = NIGHT): Ctx => testCtx(env, null, now);

beforeEach(async () => {
  env = testEnv();
  env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, time_zone, created_at, updated_at) VALUES ('ann', 'human', 'ann', 'Ann', 'Asia/Shanghai', 0, 0)").run();
  env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('bob', 'human', 'bob', 'Bob', 0, 0)").run();
  await subscribe(ctx(), "ann", { endpoint: "https://push.test/1", keys: { p256dh: "k", auth: "a" } });
});

describe("quiet hours", () => {
  it("finds the end of a window that wraps past midnight in the account's zone", () => {
    const end = Date.UTC(2027, 0, 16, 0, 0); // 08:00 Shanghai
    expect(quietUntil(NIGHT, "Asia/Shanghai", 22 * 60, 8 * 60)).toBe(end);
    expect(quietUntil(NIGHT, "UTC", 22 * 60, 8 * 60)).toBeNull();
    expect(quietUntil(NIGHT, "Asia/Shanghai", 9 * 60, 17 * 60)).toBeNull();
  });

  it("sends outside the window, holds the first push inside it and drops the rest", async () => {
    expect(await plan(ctx(), "ann", "like", "bob")).toMatchObject({ action: "send", actor: { name: "Bob", username: "bob" } });
    expect(await plan(ctx(), "bob", "like", "ann")).toEqual({ action: "drop" });

    await setQuietHours(ctx(), "ann", { enabled: true, start: 22 * 60, end: 8 * 60 });
    const until = Date.UTC(2027, 0, 16, 0, 0);
    expect(await plan(ctx(), "ann", "like", "bob")).toEqual({ action: "hold", until });
    expect(await plan(ctx(), "ann", "reply", "bob")).toEqual({ action: "drop" });

    expect(await digest(ctx(until - 60_000), "ann")).toEqual({ until });
    expect(await digest(ctx(until), "ann")).toMatchObject({ subscriptions: [{ endpoint: "https://push.test/1" }] });
    expect(await plan(ctx(until), "ann", "like", "bob")).toMatchObject({ action: "send" });

    env.config["push.quiet_digest"] = false;
    expect(await plan(ctx(NIGHT + 86_400_000), "ann", "like", "bob")).toEqual({ action: "drop" });
  });
});
