import { beforeEach, describe, expect, it } from "vitest";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { OTP_LIMITS, startEmailOtp } from "./index.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
let env: TestEnv;
const send = (i: number, email: string, ip = "ip1") => startEmailOtp(testCtx(env, null, NOW + i * MIN), email, "en", ip);

beforeEach(() => {
  env = testEnv();
});

describe("sign-in code quota", () => {
  it("caps sends per email per day, then allows them again", async () => {
    for (let i = 0; i < OTP_LIMITS.email.max; i++) await send(i, "a@example.com", `ip${i}`);
    await expect(send(OTP_LIMITS.email.max, "a@example.com", "other")).rejects.toThrow();
    await send(OTP_LIMITS.email.windowMs / MIN + 1, "a@example.com", "other");
  });

  it("caps sends per IP per hour across addresses", async () => {
    for (let i = 0; i < OTP_LIMITS.ip.max; i++) await send(0, `u${i}@example.com`);
    await expect(send(0, "next@example.com")).rejects.toThrow();
    await send(0, "next@example.com", "ip2");
  });
});
