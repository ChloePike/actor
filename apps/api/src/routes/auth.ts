import { CompleteSignup, EmailOtpStart, EmailOtpVerify } from "@app/contracts";
import { AppError } from "@app/core";
import * as auth from "@app/domain/auth";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Context } from "hono";
import * as v from "valibot";
import { router, type AppEnv } from "../lib/app.ts";
import { limit, viewerOf } from "../lib/guards.ts";
import { body } from "../lib/validate.ts";

const REFRESH_COOKIE = "sp_rt";

async function turnstile(c: Context<AppEnv>, token: string): Promise<void> {
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret: c.env.TURNSTILE_SECRET, response: token, remoteip: c.req.header("cf-connecting-ip") ?? "" }),
  });
  const j = (await r.json()) as { success: boolean };
  if (!j.success) throw new AppError("forbidden", "turnstile");
}

async function signIn(c: Context<AppEnv>, accountId: string) {
  const ctx = c.get("ctx");
  const s = await auth.issueSession(ctx, accountId, c.env.TOKEN_SECRET, { userAgent: c.req.header("user-agent"), country: c.req.raw.cf?.country as string | undefined });
  setCookie(c, REFRESH_COOKIE, s.refreshToken, { httpOnly: true, secure: true, sameSite: "Lax", path: "/api/v1/auth", maxAge: auth.REFRESH_TTL_SEC });
  const acct = await ctx.db.get("core").prepare("SELECT username, status FROM accounts WHERE id = ?").bind(accountId).first<{ username: string | null; status: string }>();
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
    return signIn(c, await auth.verifyEmailOtp(c.get("ctx"), input.email, input.code));
  })
  .post("/google", async (c) => {
    await limit(c, c.env.RL_AUTH);
    const input = await body(c, v.object({ code: v.string(), redirectUri: v.pipe(v.string(), v.url()) }));
    if (!input.redirectUri.startsWith(c.env.PUBLIC_ORIGIN)) throw new AppError("bad_request");
    const id = await auth.signInWithGoogle(c.get("ctx"), { code: input.code, redirectUri: input.redirectUri, clientId: c.env.GOOGLE_CLIENT_ID, clientSecret: c.env.GOOGLE_CLIENT_SECRET });
    return signIn(c, id);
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
    await auth.completeSignup(c.get("ctx"), me.id, input);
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
