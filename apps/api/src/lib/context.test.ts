import { describe, expect, it } from "vitest";
import { suspendedMayCall } from "./context.ts";

describe("suspended account token", () => {
  it("reaches only its account, standing, decisions, appeals and sign-out", () => {
    expect(suspendedMayCall("GET", "/api/v1/accounts/me")).toBe(true);
    expect(suspendedMayCall("GET", "/api/v1/me/standing")).toBe(true);
    expect(suspendedMayCall("GET", "/api/v1/me/decisions/abc")).toBe(true);
    expect(suspendedMayCall("POST", "/api/v1/me/decisions/abc/appeal")).toBe(true);
    expect(suspendedMayCall("POST", "/api/v1/auth/logout")).toBe(true);
    expect(suspendedMayCall("POST", "/api/v1/posts")).toBe(false);
    expect(suspendedMayCall("POST", "/api/v1/auth/realtime-ticket")).toBe(false);
    expect(suspendedMayCall("GET", "/api/v1/me/decisions/abc/x")).toBe(false);
    expect(suspendedMayCall("PUT", "/api/v1/me/standing")).toBe(false);
  });
});
