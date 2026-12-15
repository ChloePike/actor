import { AdminGoogleSignIn, CompleteSignup, EmailOtpStart, EmailOtpVerify, GoogleSignIn, type AdminAuthConfig, type AdminTokenResponse } from "@app/contracts";
import { AppError } from "@app/core";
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
import { body } from "../lib/validate.ts";

const REFRESH_COOKIE = "sp_rt";

/** Cloudflare's documented always-pass test secret: siteverify would accept anything, so local dev skips the network call. */
const TURNSTILE_TEST_SECRET = "1x0000000000000000000000000000000AA";

async function turnstile(c: Context<AppEnv>, token: string): Promise<void> {
  if (c.env.TURNSTILE_SECRET === TURNSTILE_TEST_SECRET) return;
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret: c.env.TURNSTILE_SECRET, response: token, remoteip: c.req.header("cf-connecting-ip") ?? "" }),
  });
  const j = (await r.json()) as { success: boolean };
  if (!j.success) throw new AppError("forbidden", "turnstile");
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
    await auth.startEmailOtp(c.get("ctx"), input.email, c.req.header("accept-language")?.split(",")[0] ?? "zh-CN");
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
    if (!input.redirectUri.startsWith(c.env.PUBLIC_ORIGIN)) throw new AppError("bad_request");
    const id = await auth.signInWithGoogle(c.get("ctx"), { code: input.code, redirectUri: input.redirectUri, clientId: c.env.GOOGLE_CLIENT_ID, clientSecret: c.env.GOOGLE_CLIENT_SECRET });
    return signIn(c, id, input.timeZone);
  })
  .post("/refresh", async (c) => {
    const token = getCookie(c, REFRESH_COOKIE);
    if (!token) throw new AppError("unauthorized");
    const s = await auth.refreshSession(c.get("ctx"), token, c.env.TOKEN_SECRET);
    setCookie(c, REFRESH_COOKIE, s.refreshToken, { httpOnly: true, secure: true, sameSite: "Lax", path: "/api/v1/auth", maxAge: auth.REFRESH_TTL_SEC });
    return c.json({ accessToken: s.accessToken, expiresIn: s.expiresIn, account: { id: s.accountId } });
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
 * active admin / moderator accounts get a session. The refresh cookie is separate from the app's (own name,
 * path limited to these routes), so signing out of one never signs out of the other. The console must be
 * same-site with the API (admin.<host>) for the SameSite=Strict cookie to be sent.
 */
const ADMIN_REFRESH_COOKIE = "sp_admin_rt";
const ADMIN_COOKIE_PATH = "/api/v1/admin/auth";

async function staffSignIn(c: Context<AppEnv>, accountId: string) {
  const ctx = c.get("ctx");
  const staff = await auth.staffAccount(ctx, accountId);
  const s = await auth.issueSession(ctx, accountId, c.env.TOKEN_SECRET, { userAgent: c.req.header("user-agent"), country: c.req.raw.cf?.country as string | undefined });
  setCookie(c, ADMIN_REFRESH_COOKIE, s.refreshToken, { httpOnly: true, secure: true, sameSite: "Strict", path: ADMIN_COOKIE_PATH, maxAge: auth.REFRESH_TTL_SEC });
  return c.json<AdminTokenResponse>({ accessToken: s.accessToken, expiresIn: s.expiresIn, account: staff });
}

export const adminAuthRoutes = router()
  .get("/config", (c) => c.json<AdminAuthConfig>({ googleClientId: c.env.GOOGLE_CLIENT_ID, turnstileSiteKey: c.env.TURNSTILE_SITE_KEY }))
  .post("/email/start", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, EmailOtpStart);
    await turnstile(c, input.turnstileToken);
    await auth.startEmailOtp(c.get("ctx"), input.email, c.req.header("accept-language")?.split(",")[0] ?? "zh-CN");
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
    if (!input.redirectUri.startsWith(c.env.ADMIN_ORIGIN)) throw new AppError("bad_request");
    const id = await auth.signInWithGoogle(c.get("ctx"), { code: input.code, redirectUri: input.redirectUri, clientId: c.env.GOOGLE_CLIENT_ID, clientSecret: c.env.GOOGLE_CLIENT_SECRET }, false);
    return staffSignIn(c, id);
  })
  .post("/refresh", async (c) => {
    const token = getCookie(c, ADMIN_REFRESH_COOKIE);
    if (!token) throw new AppError("unauthorized");
    const ctx = c.get("ctx");
    const s = await auth.refreshSession(ctx, token, c.env.TOKEN_SECRET);
    // A role revoked since sign-in ends the console session
    if (!s.role) {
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
