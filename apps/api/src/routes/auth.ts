import {
  AdminGoogleSignIn,
  CompleteSignup,
  EmailOtpStart,
  EmailOtpVerify,
  GoogleSignIn,
  TwoFactorPasskey,
  TwoFactorPasskeyAdd,
  TwoFactorTicket,
  TwoFactorTotpConfirm,
  TwoFactorVerify,
  type AdminAuthConfig,
  type AdminEnrolled,
  type AdminSignInResponse,
  type AdminTokenResponse,
  type PasskeyOptions,
  type TotpSetup,
} from "@app/contracts";
import { AppError, secretKeys, type RelyingParty } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as auth from "@app/domain/auth";
import * as referrals from "@app/domain/referrals";
import * as commerce from "@app/domain/commerce";
import { TERMS_VERSION } from "@app/i18n/legal";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Context } from "hono";
import * as v from "valibot";
import { router, type AppEnv } from "../lib/app.ts";
import { limit, viewerOf } from "../lib/guards.ts";
import { meView } from "../lib/me.ts";
import { body } from "../lib/validate.ts";

const REFRESH_COOKIE = "sp_rt";

/** Cloudflare's documented always-pass test secret: siteverify would accept anything, so local dev skips the network call. */
const TURNSTILE_TEST_SECRET = "1x0000000000000000000000000000000AA";

/** No site key (build variable TURNSTILE_SITE_KEY empty) turns the check off; the clients then show no widget. */
async function turnstile(c: Context<AppEnv>, token: string): Promise<void> {
  if (!c.env.TURNSTILE_SITE_KEY || c.env.TURNSTILE_SECRET === TURNSTILE_TEST_SECRET) return;
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret: c.env.TURNSTILE_SECRET, response: token, remoteip: c.req.header("cf-connecting-ip") ?? "" }),
  });
  const j = (await r.json()) as { success: boolean };
  if (!j.success) throw new AppError("forbidden", "turnstile");
}

/** The caller's IP, hashed with the token secret like referral IPs, for the sign-in code quota */
async function ipHash(c: Context<AppEnv>): Promise<string | undefined> {
  const ip = c.req.header("cf-connecting-ip");
  return ip ? referrals.hashIp(ip, c.env.TOKEN_SECRET) : undefined;
}

async function signIn(c: Context<AppEnv>, accountId: string, timeZone: string | undefined) {
  const ctx = c.get("ctx");
  if (timeZone) await accounts.adoptTimeZone(ctx, accountId, timeZone);
  const s = await auth.issueSession(ctx, accountId, c.env.TOKEN_SECRET, { userAgent: c.req.header("user-agent"), country: c.req.raw.cf?.country as string | undefined });
  setCookie(c, REFRESH_COOKIE, s.refreshToken, { httpOnly: true, secure: true, sameSite: "Lax", path: "/api/v1/auth", maxAge: auth.REFRESH_TTL_SEC });
  const acct = await ctx.db.get("core").prepare("SELECT username, status FROM accounts WHERE id = ?").bind(accountId).first<{ username: string | null; status: string }>();
  // Signing in during the deletion undo period restores the account.
  if (acct?.status === "deleting" && (await accounts.cancelDeletion(ctx, accountId))) acct.status = "active";
  if (acct?.status === "active") await commerce.grantFreeMonthly(ctx, accountId);
  return c.json({ accessToken: s.accessToken, expiresIn: s.expiresIn, account: { id: accountId, username: acct?.username ?? null, needsSignup: acct?.status === "pending" } });
}

export const authRoutes = router()
  .post("/email/start", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, EmailOtpStart);
    await turnstile(c, input.turnstileToken);
    await auth.startEmailOtp(c.get("ctx"), input.email, c.req.header("accept-language")?.split(",")[0] ?? "zh-CN", await ipHash(c));
    return c.body(null, 204);
  })
  .post("/email/verify", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, EmailOtpVerify);
    return signIn(c, await auth.verifyEmailOtp(c.get("ctx"), input.email, input.code), input.timeZone);
  })
  .post("/google", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, GoogleSignIn);
    const id = await auth.signInWithGoogle(c.get("ctx"), { idToken: input.idToken, nonce: input.nonce, clientId: c.env.GOOGLE_CLIENT_ID });
    return signIn(c, id, input.timeZone);
  })
  .post("/refresh", async (c) => {
    const token = getCookie(c, REFRESH_COOKIE);
    if (!token) throw new AppError("unauthorized");
    const s = await auth.refreshSession(c.get("ctx"), token, c.env.TOKEN_SECRET);
    setCookie(c, REFRESH_COOKIE, s.refreshToken, { httpOnly: true, secure: true, sameSite: "Lax", path: "/api/v1/auth", maxAge: auth.REFRESH_TTL_SEC });
    const me = await meView(c.get("ctx"), s.accountId).catch(() => undefined);
    return c.json({ accessToken: s.accessToken, expiresIn: s.expiresIn, account: { id: s.accountId }, me });
  })
  .post("/signup", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, CompleteSignup);
    const ctx = c.get("ctx");
    // Only the version this API ships counts as accepted; an older bundle's leaves it unset, so the person is asked again.
    const done = await auth.completeSignup(ctx, me.id, { ...input, termsVersion: input.termsVersion === TERMS_VERSION ? TERMS_VERSION : null });
    if (done && input.inviteCode) {
      const ip = c.req.header("cf-connecting-ip");
      await referrals.attach(ctx, me.id, input.inviteCode, ip ? await referrals.hashIp(ip, c.env.TOKEN_SECRET) : null);
    }
    return c.body(null, 204);
  })
  .post("/logout", async (c) => {
    const me = viewerOf(c);
    const sid = c.get("sessionId");
    if (sid) {
      await auth.revokeSession(c.get("ctx"), me.id, sid);
      await c.env.USER_HUB.getByName(me.id).disconnectSession(sid);
    }
    deleteCookie(c, REFRESH_COOKIE, { path: "/api/v1/auth" });
    return c.body(null, 204);
  })
  .post("/realtime-ticket", async (c) => {
    const me = viewerOf(c);
    return c.json({ ticket: await auth.realtimeTicket(me.id, c.get("sessionId") ?? "", c.env.TOKEN_SECRET, Date.now()) });
  });

/**
 * Admin console sign-in, under /api/v1/admin/auth so it shares the admin CORS policy.
 * Same OTP and Google flows, but unknown identities are refused instead of creating an account, and only
 * active staff accounts get a session. The refresh cookie is separate from the app's (own name,
 * path limited to these routes), so signing out of one never signs out of the other. The console must be
 * same-site with the API (admin.<host>) for the SameSite=Strict cookie to be sent.
 *
 * Second factor (domain auth/twofactor.ts): after the first step a staff member with factors, or without any while
 * staff.require_2fa is on, gets a ticket instead of a session and finishes under /2fa (verify) or /2fa/enrol.
 */
const ADMIN_REFRESH_COOKIE = "sp_admin_rt";
const ADMIN_COOKIE_PATH = "/api/v1/admin/auth";

async function issueStaffSession(c: Context<AppEnv>, accountId: string, level: 1 | 2): Promise<AdminTokenResponse> {
  const ctx = c.get("ctx");
  const staff = await auth.staffAccount(ctx, accountId);
  const s = await auth.issueSession(ctx, accountId, c.env.TOKEN_SECRET, { userAgent: c.req.header("user-agent"), country: c.req.raw.cf?.country as string | undefined, staff: level });
  setCookie(c, ADMIN_REFRESH_COOKIE, s.refreshToken, { httpOnly: true, secure: true, sameSite: "Strict", path: ADMIN_COOKIE_PATH, maxAge: auth.REFRESH_TTL_SEC });
  return { accessToken: s.accessToken, expiresIn: s.expiresIn, account: staff };
}

/** After the email code or Google: a session, or a ticket for the second factor */
async function staffSignIn(c: Context<AppEnv>, accountId: string) {
  const ctx = c.get("ctx");
  const gate = await auth.signInGate(ctx, accountId);
  if (!gate) return c.json<AdminSignInResponse>(await issueStaffSession(c, accountId, 1));
  return c.json<AdminSignInResponse>({ twoFactor: { ticket: await auth.signInTicket(accountId, c.env.TOKEN_SECRET, ctx.now), ...gate } });
}

/** The account a sign-in ticket names, which must still be staff */
async function ticketStaff(c: Context<AppEnv>, ticket: string): Promise<string> {
  return auth.ticketAccount(ticket, c.env.TOKEN_SECRET, c.get("ctx").now);
}

/** Enrolment at sign-in is only for a staff member with no factor yet; one who has a factor proves it instead. */
async function enrolling(c: Context<AppEnv>, ticket: string): Promise<{ id: string; username: string | null }> {
  const id = await ticketStaff(c, ticket);
  const [staff, has] = await Promise.all([auth.staffAccount(c.get("ctx"), id), auth.hasFactors(c.get("ctx"), id)]);
  if (has) throw new AppError("forbidden");
  return staff;
}

export const staffKeys = (env: Env) => {
  if (!env.STAFF_2FA_KEY) throw new AppError("internal", "STAFF_2FA_KEY is not set");
  return secretKeys(env.STAFF_2FA_KEY);
};
export const relyingParty = (env: Env): RelyingParty => ({ rpId: new URL(env.ADMIN_ORIGIN).hostname, origin: env.ADMIN_ORIGIN });
export const totpIssuer = (env: Env) => new URL(env.ADMIN_ORIGIN).host;

/** Names a passkey shows in the browser's dialog (and the authenticator app's label): the username, else the account id */
export const passkeyUser = (staff: { id: string; username: string | null }) => ({ name: staff.username ?? staff.id, displayName: staff.username ?? staff.id });

export const adminAuthRoutes = router()
  .get("/config", (c) => c.json<AdminAuthConfig>({ googleClientId: c.env.GOOGLE_CLIENT_ID, turnstileSiteKey: c.env.TURNSTILE_SITE_KEY }))
  .post("/email/start", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, EmailOtpStart);
    await turnstile(c, input.turnstileToken);
    await auth.startEmailOtp(c.get("ctx"), input.email, c.req.header("accept-language")?.split(",")[0] ?? "zh-CN", await ipHash(c));
    return c.body(null, 204);
  })
  .post("/email/verify", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, EmailOtpVerify);
    return staffSignIn(c, await auth.verifyEmailOtp(c.get("ctx"), input.email, input.code, false));
  })
  .post("/google", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, AdminGoogleSignIn);
    const id = await auth.signInWithGoogle(c.get("ctx"), { ...input, clientId: c.env.GOOGLE_CLIENT_ID }, false);
    return staffSignIn(c, id);
  })
  // ---------- second factor ----------
  .post("/2fa/verify", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, TwoFactorVerify);
    const id = await ticketStaff(c, input.ticket);
    const keys = await staffKeys(c.env);
    if (input.method === "totp") await auth.verifyTotp(c.get("ctx"), id, keys, input.code);
    else await auth.useRecoveryCode(c.get("ctx"), id, keys, input.code);
    return c.json<AdminTokenResponse>(await issueStaffSession(c, id, 2));
  })
  .post("/2fa/passkey/options", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, TwoFactorTicket);
    const staff = await auth.staffAccount(c.get("ctx"), await ticketStaff(c, input.ticket));
    return c.json<PasskeyOptions>(await auth.passkeyOptions(c.get("ctx"), staff.id, "authenticate", relyingParty(c.env), passkeyUser(staff)));
  })
  .post("/2fa/passkey", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, TwoFactorPasskey);
    const id = await ticketStaff(c, input.ticket);
    await auth.verifyPasskey(c.get("ctx"), id, relyingParty(c.env), input);
    return c.json<AdminTokenResponse>(await issueStaffSession(c, id, 2));
  })
  .post("/2fa/enrol/totp", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, TwoFactorTicket);
    const staff = await enrolling(c, input.ticket);
    return c.json<TotpSetup>(await auth.startTotp(c.get("ctx"), staff.id, await staffKeys(c.env), totpIssuer(c.env), passkeyUser(staff).name));
  })
  .post("/2fa/enrol/totp/confirm", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, TwoFactorTotpConfirm);
    const { id } = await enrolling(c, input.ticket);
    const { recoveryCodes } = await auth.confirmTotp(c.get("ctx"), id, await staffKeys(c.env), input.code);
    return c.json<AdminEnrolled>({ ...(await issueStaffSession(c, id, 2)), recoveryCodes });
  })
  .post("/2fa/enrol/passkey/options", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, TwoFactorTicket);
    const staff = await enrolling(c, input.ticket);
    return c.json<PasskeyOptions>(await auth.passkeyOptions(c.get("ctx"), staff.id, "register", relyingParty(c.env), passkeyUser(staff)));
  })
  .post("/2fa/enrol/passkey", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, TwoFactorPasskeyAdd);
    const { id } = await enrolling(c, input.ticket);
    const { recoveryCodes } = await auth.addPasskey(c.get("ctx"), id, await staffKeys(c.env), relyingParty(c.env), input);
    return c.json<AdminEnrolled>({ ...(await issueStaffSession(c, id, 2)), recoveryCodes });
  })
  .post("/refresh", async (c) => {
    const token = getCookie(c, ADMIN_REFRESH_COOKIE);
    if (!token) throw new AppError("unauthorized");
    const ctx = c.get("ctx");
    const s = await auth.refreshSession(ctx, token, c.env.TOKEN_SECRET);
    // A role revoked since sign-in ends the console session, and so does 2FA becoming required for a session
    // that was signed in without it
    if (!s.role || (s.staff === 1 && (await auth.requires2fa(ctx)))) {
      await auth.revokeSession(ctx, s.accountId, s.sessionId);
      deleteCookie(c, ADMIN_REFRESH_COOKIE, { path: ADMIN_COOKIE_PATH });
      throw new AppError("unauthorized");
    }
    setCookie(c, ADMIN_REFRESH_COOKIE, s.refreshToken, { httpOnly: true, secure: true, sameSite: "Strict", path: ADMIN_COOKIE_PATH, maxAge: auth.REFRESH_TTL_SEC });
    const staff = await auth.staffAccount(ctx, s.accountId);
    return c.json<AdminTokenResponse>({ accessToken: s.accessToken, expiresIn: s.expiresIn, account: staff });
  })
  .post("/logout", async (c) => {
    const me = viewerOf(c);
    const sid = c.get("sessionId");
    if (sid) await auth.revokeSession(c.get("ctx"), me.id, sid);
    deleteCookie(c, ADMIN_REFRESH_COOKIE, { path: ADMIN_COOKIE_PATH });
    return c.body(null, 204);
  });
