import { base32Decode, hotp, secretKeys, totpStep, verifyToken, type SecretKeys } from "@app/core";
import { WEBAUTHN_VECTORS as V } from "@app/core/webauthn-vectors";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import type { RateLimiter } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import {
  addPasskey,
  confirmTotp,
  issueSession,
  refreshSession,
  regenerateRecoveryCodes,
  removeFactor,
  resetFactors,
  securityView,
  signInGate,
  signInTicket,
  startTotp,
  ticketAccount,
  useRecoveryCode,
  verifyPasskey,
  verifyTotp,
} from "./index.ts";

const NOW = 1_800_000_000_000;
const SECRET = "token-secret";
const rp = { rpId: V.rpId, origin: V.origin };
let env: TestEnv;
let clock: number;
let keys: SecretKeys;
let hits: number;

/** Counts attempts like the UserHub does, 5 per window */
const rate: RateLimiter = { hit: async () => ++hits <= 5, restrict: async () => {} };
const ctx = (at = clock): Ctx => ({ ...testCtx(env, { id: "carol", tier: 0, role: "admin" }, at), rate });

async function enrolTotp(): Promise<{ secret: Uint8Array; codes: string[] }> {
  const setup = await startTotp(ctx(), "carol", keys, "admin.example.test", "carol");
  const secret = base32Decode(setup.secret);
  const { recoveryCodes } = await confirmTotp(ctx(), "carol", keys, await hotp(secret, totpStep(clock)));
  hits = 0;
  return { secret, codes: recoveryCodes! };
}

beforeEach(async () => {
  env = testEnv();
  clock = NOW;
  hits = 0;
  keys = await secretKeys("staff-2fa-key");
  env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, role, status, created_at, updated_at) VALUES ('carol', 'human', 'carol', 'Carol', 'admin', 'active', 0, 0)").run();
});

describe("sign-in gate", () => {
  it("asks a staff member without factors to enrol while 2FA is required, and lets them in when it is not", async () => {
    expect(await signInGate(ctx(), "carol")).toEqual({ mode: "enrol", methods: [] });
    env.config["staff.require_2fa"] = false;
    expect(await signInGate(ctx(), "carol")).toBeNull();
  });

  it("asks for a factor once one is enrolled, with the methods the account can use", async () => {
    env.config["staff.require_2fa"] = false;
    await enrolTotp();
    expect(await signInGate(ctx(), "carol")).toEqual({ mode: "verify", methods: ["totp", "recovery"] });
  });

  it("issues a ticket only for the 2fa audience, which expires", async () => {
    const t = await signInTicket("carol", SECRET, NOW);
    expect(await ticketAccount(t, SECRET, NOW + 599_000)).toBe("carol");
    await expect(ticketAccount(t, SECRET, NOW + 601_000)).rejects.toMatchObject({ code: "unauthorized" });
    expect(await verifyToken(t, SECRET, "access", NOW / 1000)).toBeNull();
  });

  it("puts the staff role only into console sessions, and reports their level on refresh", async () => {
    const app = await issueSession(ctx(), "carol", SECRET, {});
    expect((await verifyToken(app.accessToken, SECRET, "access", NOW / 1000))?.role).toBeUndefined();
    expect(await refreshSession(ctx(), app.refreshToken, SECRET)).toMatchObject({ role: null, staff: 0 });
    const console = await issueSession(ctx(), "carol", SECRET, { staff: 2 });
    expect((await verifyToken(console.accessToken, SECRET, "access", NOW / 1000))?.role).toBe("admin");
    expect(await refreshSession(ctx(), console.refreshToken, SECRET)).toMatchObject({ role: "admin", staff: 2 });
  });
});

describe("authenticator app", () => {
  it("stores the secret sealed and turns it on only with a valid code", async () => {
    const setup = await startTotp(ctx(), "carol", keys, "admin.example.test", "carol");
    expect(setup.uri).toContain(`secret=${setup.secret}`);
    const row = env.core.prepare("SELECT secret, enabled_at FROM staff_factors").get() as { secret: string; enabled_at: number | null };
    expect(row.secret).not.toContain(setup.secret);
    expect(row.enabled_at).toBeNull();
    await expect(confirmTotp(ctx(), "carol", keys, "000000")).rejects.toMatchObject({ code: "two_factor_invalid" });
    const { recoveryCodes } = await confirmTotp(ctx(), "carol", keys, await hotp(base32Decode(setup.secret), totpStep(clock)));
    expect(recoveryCodes).toHaveLength(10);
    await expect(startTotp(ctx(), "carol", keys, "x", "carol")).rejects.toMatchObject({ code: "conflict" });
  });

  it("accepts a code once, never one of an earlier step, and a step of drift", async () => {
    const { secret } = await enrolTotp();
    // The enrolment code's step is used up
    await expect(verifyTotp(ctx(), "carol", keys, await hotp(secret, totpStep(clock)))).rejects.toMatchObject({ code: "two_factor_invalid" });
    clock += 30_000;
    const code = await hotp(secret, totpStep(clock));
    await verifyTotp(ctx(), "carol", keys, code);
    await expect(verifyTotp(ctx(), "carol", keys, code)).rejects.toMatchObject({ code: "two_factor_invalid" });
    clock += 60_000;
    // The phone runs a step ahead
    await verifyTotp(ctx(), "carol", keys, await hotp(secret, totpStep(clock) + 1));
    // The current step is now older than the last one used
    await expect(verifyTotp(ctx(), "carol", keys, await hotp(secret, totpStep(clock)))).rejects.toMatchObject({ code: "two_factor_invalid" });
  });

  it("limits code attempts per account", async () => {
    await enrolTotp();
    for (let i = 0; i < 5; i++) await expect(verifyTotp(ctx(), "carol", keys, "000000")).rejects.toMatchObject({ code: "two_factor_invalid" });
    await expect(verifyTotp(ctx(), "carol", keys, "000000")).rejects.toMatchObject({ code: "rate_limited" });
  });
});

describe("recovery codes", () => {
  it("are kept hashed, work once each, in any case and spacing, and are replaced as a set", async () => {
    const { codes } = await enrolTotp();
    const stored = env.core.prepare("SELECT code_hash FROM staff_recovery_codes").all() as Array<{ code_hash: string }>;
    expect(stored).toHaveLength(10);
    expect(stored.map((r) => r.code_hash)).not.toContain(codes[0]);
    await useRecoveryCode(ctx(), "carol", keys, ` ${codes[0]!.toUpperCase().replace("-", " ")} `);
    await expect(useRecoveryCode(ctx(), "carol", keys, codes[0]!)).rejects.toMatchObject({ code: "two_factor_invalid" });
    expect((await securityView(ctx(), "carol")).recoveryCodesLeft).toBe(9);
    const fresh = await regenerateRecoveryCodes(ctx(), "carol", keys);
    await expect(useRecoveryCode(ctx(), "carol", keys, codes[1]!)).rejects.toMatchObject({ code: "two_factor_invalid" });
    await useRecoveryCode(ctx(), "carol", keys, fresh[0]!);
  });

  it("do not open with another key", async () => {
    const { codes } = await enrolTotp();
    await expect(useRecoveryCode(ctx(), "carol", await secretKeys("other"), codes[0]!)).rejects.toMatchObject({ code: "two_factor_invalid" });
  });
});

describe("passkeys", () => {
  const challenge = (id: string, purpose: string, value: string) =>
    env.core.prepare("INSERT INTO staff_webauthn_challenges (id, account_id, purpose, challenge, expires_at) VALUES (?, 'carol', ?, ?, ?)").run(id, purpose, value, NOW + 60_000);

  it("registers with a single-use challenge and signs in with the counter checked", async () => {
    const k = V.es256;
    challenge("r1", "register", k.registration.challenge);
    const { recoveryCodes } = await addPasskey(ctx(), "carol", keys, rp, { challengeId: "r1", name: "Laptop", credential: k.registration });
    expect(recoveryCodes).toHaveLength(10);
    // The challenge is gone after use
    await expect(addPasskey(ctx(), "carol", keys, rp, { challengeId: "r1", name: "Again", credential: k.registration })).rejects.toMatchObject({ code: "two_factor_invalid" });
    expect(await signInGate(ctx(), "carol")).toEqual({ mode: "verify", methods: ["passkey", "recovery"] });

    challenge("a1", "authenticate", k.assertion.challenge);
    await verifyPasskey(ctx(), "carol", rp, { challengeId: "a1", credential: { id: k.credentialId, ...k.assertion } });
    expect(env.core.prepare("SELECT sign_count FROM staff_factors").get()).toEqual({ sign_count: 5 });
    // The same assertion again: its challenge is used, and a fresh challenge cannot make an old signature valid
    challenge("a2", "authenticate", k.assertion.challenge);
    await expect(verifyPasskey(ctx(), "carol", rp, { challengeId: "a2", credential: { id: k.credentialId, ...k.assertion } })).rejects.toMatchObject({ message: "counter" });
    await expect(verifyPasskey(ctx(), "carol", rp, { challengeId: "a1", credential: { id: k.credentialId, ...k.assertion } })).rejects.toMatchObject({ message: "challenge" });
  });

  it("refuses an expired challenge and one issued for the other ceremony", async () => {
    const k = V.rs256;
    challenge("r1", "authenticate", k.registration.challenge);
    await expect(addPasskey(ctx(), "carol", keys, rp, { challengeId: "r1", name: "Key", credential: k.registration })).rejects.toMatchObject({ message: "challenge" });
    challenge("r2", "register", k.registration.challenge);
    await expect(addPasskey(ctx(NOW + 61_000), "carol", keys, rp, { challengeId: "r2", name: "Key", credential: k.registration })).rejects.toMatchObject({ message: "challenge" });
  });
});

describe("managing factors", () => {
  it("keeps the last factor while 2FA is required; removing it otherwise drops the recovery codes", async () => {
    await enrolTotp();
    const id = (await securityView(ctx(), "carol")).totp!.id;
    await expect(removeFactor(ctx(), "carol", id)).rejects.toMatchObject({ code: "two_factor_required" });
    env.config["staff.require_2fa"] = false;
    await removeFactor(ctx(), "carol", id);
    expect(await securityView(ctx(), "carol")).toMatchObject({ totp: null, passkeys: [], recoveryCodesLeft: 0 });
  });

  it("a reset clears every factor and ends console sessions only", async () => {
    await enrolTotp();
    const app = await issueSession(ctx(), "carol", SECRET, {});
    const console = await issueSession(ctx(), "carol", SECRET, { staff: 2 });
    await resetFactors(ctx(), "carol");
    expect(await signInGate(ctx(), "carol")).toEqual({ mode: "enrol", methods: [] });
    await expect(refreshSession(ctx(), console.refreshToken, SECRET)).rejects.toMatchObject({ code: "unauthorized" });
    await refreshSession(ctx(), app.refreshToken, SECRET);
  });
});
