/**
 * Sign-in: Google or email OTP; there are no passwords.
 * A new identity creates a pending account, which becomes active after birthday (age check) and username are set.
 */
import type { IdentityView, Page, SessionView, StaffRole } from "@app/contracts";
import { AppError, ageOn, decodeCursor, encodeCursor, newId, numericCode, randomToken, safeEqual, sha256Hex, signToken } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import { recordActive, utcDay } from "../analytics/index.ts";
import { CONFIG_DEFAULTS, effectiveTier } from "../config/index.ts";
import type { Ctx } from "../context.ts";

export * from "./twofactor.ts";

export const ACCESS_TTL_SEC = 15 * 60;
export const REFRESH_TTL_SEC = 60 * 24 * 3600;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

/** Code sends allowed per hashed IP and per email address in their windows (on top of one per minute per email) */
export const OTP_LIMITS = { ip: { max: 20, windowMs: 60 * 60 * 1000 }, email: { max: 10, windowMs: 24 * 60 * 60 * 1000 } };

/** Counts a send for each key and says whether all of them are still within their limit */
async function otpQuota(ctx: Ctx, keys: Array<{ key: string; max: number; windowMs: number }>): Promise<boolean> {
  const db = ctx.db.primary("core");
  const day = 24 * 60 * 60 * 1000;
  const res = await batch(db, [
    stmt(db, "DELETE FROM otp_limits WHERE window_start < ?", ctx.now - day),
    ...keys.map((k) =>
      stmt(
        db,
        `INSERT INTO otp_limits (key, window_start, n) VALUES (?1, ?2, 1)
         ON CONFLICT(key) DO UPDATE SET n = CASE WHEN window_start <= ?2 - ?3 THEN 1 ELSE n + 1 END,
           window_start = CASE WHEN window_start <= ?2 - ?3 THEN ?2 ELSE window_start END
         RETURNING n`,
        k.key,
        ctx.now,
        k.windowMs,
      ),
    ),
  ]);
  return keys.every((k, i) => ((res[i + 1]?.results[0] as { n: number } | undefined)?.n ?? 0) <= k.max);
}

/** `ipHash`: the caller's IP, hashed (referrals.hashIp); without it only the email is counted */
export async function startEmailOtp(ctx: Ctx, email: string, locale: string, ipHash?: string): Promise<void> {
  const db = ctx.db.get("core");
  const prev = await one<{ sent_at: number }>(db, "SELECT sent_at FROM email_otps WHERE email = ?", email);
  if (prev && ctx.now - prev.sent_at < OTP_RESEND_MS) throw new AppError("rate_limited", "try again later");
  const keys = [{ key: `e:${email}`, ...OTP_LIMITS.email }, ...(ipHash ? [{ key: `i:${ipHash}`, ...OTP_LIMITS.ip }] : [])];
  if (!(await otpQuota(ctx, keys))) throw new AppError("rate_limited", "too many codes");
  const code = numericCode(6);
  await run(
    db,
    `INSERT INTO email_otps (email, code_hash, attempts, expires_at, sent_at) VALUES (?, ?, 0, ?, ?)
     ON CONFLICT(email) DO UPDATE SET code_hash = excluded.code_hash, attempts = 0, expires_at = excluded.expires_at, sent_at = excluded.sent_at`,
    email,
    await sha256Hex(`${email}:${code}`),
    ctx.now + OTP_TTL_MS,
    ctx.now,
  );
  // Sending is queued: the request returns immediately and failures are retried
  await ctx.jobs.dispatch({ type: "email.otp", email, code, locale });
}

/**
 * Verify an OTP and return the account ID. A new email creates a pending account unless `create` is false
 * (admin console sign-in), in which case an unknown email is refused.
 */
export async function verifyEmailOtp(ctx: Ctx, email: string, code: string, create = true): Promise<string> {
  const db = ctx.db.get("core");
  const row = await one<{ code_hash: string; attempts: number; expires_at: number }>(db, "SELECT code_hash, attempts, expires_at FROM email_otps WHERE email = ?", email);
  if (!row || row.expires_at < ctx.now) throw new AppError("bad_request", "code expired");
  if (row.attempts >= OTP_MAX_ATTEMPTS) throw new AppError("rate_limited", "too many attempts, request a new code");
  const ok = safeEqual(row.code_hash, await sha256Hex(`${email}:${code}`));
  if (!ok) {
    await run(db, "UPDATE email_otps SET attempts = attempts + 1 WHERE email = ?", email);
    throw new AppError("bad_request", "wrong code");
  }
  await run(db, "DELETE FROM email_otps WHERE email = ?", email);
  return linkIdentity(ctx, "email", email, email, create);
}

/** An ID token the browser got from Google's redirect (`response_type=id_token`), with the nonce that tab sent. */
export interface GoogleIdToken {
  idToken: string;
  nonce: string;
  clientId: string;
}

const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
let googleKeys: { at: number; keys: Array<JsonWebKey & { kid: string }> } | null = null;

const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));

/** Google's signing keys, kept per isolate for an hour; a kid not in the set refetches once (Google rotates them). */
async function googleKey(kid: string, now: number): Promise<JsonWebKey | null> {
  const find = () => googleKeys?.keys.find((k) => k.kid === kid) ?? null;
  if (googleKeys && now - googleKeys.at < 3_600_000 && find()) return find();
  const res = await fetch(GOOGLE_CERTS);
  if (!res.ok) throw new AppError("unauthorized", "Google keys unavailable");
  googleKeys = { at: now, keys: ((await res.json()) as { keys: Array<JsonWebKey & { kid: string }> }).keys };
  return find();
}

/**
 * Verifies the ID token's RS256 signature against Google's keys, then aud, iss, exp and the nonce. No client secret:
 * the browser gets the token straight from Google, and the signature is what makes it trustworthy here.
 */
export async function googleIdentity(ctx: Ctx, input: GoogleIdToken): Promise<{ subject: string; email: string | null }> {
  const [h, p, s] = input.idToken.split(".");
  if (!h || !p || !s || !input.clientId) throw new AppError("unauthorized");
  let header: { alg?: string; kid?: string };
  let payload: { sub: string; email?: string; email_verified?: boolean; aud: string; iss: string; exp: number; nonce?: string };
  try {
    header = JSON.parse(new TextDecoder().decode(b64url(h)));
    payload = JSON.parse(new TextDecoder().decode(b64url(p)));
  } catch {
    throw new AppError("unauthorized");
  }
  if (header.alg !== "RS256" || !header.kid) throw new AppError("unauthorized");
  const jwk = await googleKey(header.kid, ctx.now);
  if (!jwk) throw new AppError("unauthorized");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok || payload.aud !== input.clientId || !GOOGLE_ISSUERS.has(payload.iss) || payload.exp * 1000 < ctx.now || !input.nonce || payload.nonce !== input.nonce) {
    throw new AppError("unauthorized");
  }
  return { subject: payload.sub, email: payload.email_verified ? payload.email ?? null : null };
}

export async function signInWithGoogle(ctx: Ctx, input: GoogleIdToken, create = true): Promise<string> {
  const g = await googleIdentity(ctx, input);
  return linkIdentity(ctx, "google", g.subject, g.email, create);
}

/** Settings "Account": the sign-in methods linked to the account */
export async function identities(ctx: Ctx, accountId: string): Promise<IdentityView[]> {
  const rows = await many<{ provider: IdentityView["provider"]; email: string | null; created_at: number }>(
    ctx.db.get("core"),
    "SELECT provider, email, created_at FROM identities INDEXED BY identities_account WHERE account_id = ? ORDER BY created_at",
    accountId,
  );
  return rows.map((r) => ({ provider: r.provider, email: r.email, createdAt: new Date(r.created_at).toISOString() }));
}

/** Link a Google account to a signed-in account; one already linked to another account is refused. */
export async function linkGoogle(ctx: Ctx, accountId: string, input: GoogleIdToken): Promise<void> {
  const g = await googleIdentity(ctx, input);
  await addIdentity(ctx, accountId, "google", g.subject, g.email);
}

/** Exported for tests: linkGoogle after the token check */
export async function addIdentity(ctx: Ctx, accountId: string, provider: IdentityView["provider"], subject: string, email: string | null): Promise<void> {
  const db = ctx.db.primary("core");
  const owner = await one<{ account_id: string }>(db, "SELECT account_id FROM identities WHERE provider = ? AND subject = ?", provider, subject);
  if (owner) {
    if (owner.account_id !== accountId) throw new AppError("identity_in_use");
    return;
  }
  // One Google account per account: linking another replaces it.
  await batch(db, [
    stmt(db, "DELETE FROM identities WHERE account_id = ? AND provider = ?", accountId, provider),
    stmt(db, "INSERT INTO identities (provider, subject, account_id, email, created_at) VALUES (?, ?, ?, ?, ?)", provider, subject, accountId, email, ctx.now),
  ]);
}

/** Unlink every identity of a provider; at least one sign-in method must remain. */
export async function unlinkIdentity(ctx: Ctx, accountId: string, provider: IdentityView["provider"]): Promise<void> {
  const db = ctx.db.primary("core");
  // Conditional on another provider existing, in one statement, so two concurrent unlinks cannot remove both.
  const r = await run(
    db,
    "DELETE FROM identities WHERE account_id = ?1 AND provider = ?2 AND EXISTS (SELECT 1 FROM identities o WHERE o.account_id = ?1 AND o.provider <> ?2)",
    accountId,
    provider,
  );
  if (!r.meta.changes) {
    if (await one(db, "SELECT 1 FROM identities WHERE account_id = ? AND provider = ?", accountId, provider)) throw new AppError("last_sign_in_method");
    throw new AppError("not_found");
  }
}

async function linkIdentity(ctx: Ctx, provider: "google" | "email", subject: string, email: string | null, create: boolean): Promise<string> {
  const db = ctx.db.get("core");
  const existing = await one<{ account_id: string }>(db, "SELECT account_id FROM identities WHERE provider = ? AND subject = ?", provider, subject);
  if (existing) return existing.account_id;
  if (!create) throw new AppError("forbidden");
  const id = newId(ctx.now);
  await batch(db, [
    stmt(db, "INSERT INTO accounts (id, kind, status, created_at, updated_at) VALUES (?, 'human', 'pending', ?, ?)", id, ctx.now, ctx.now),
    stmt(db, "INSERT INTO identities (provider, subject, account_id, email, created_at) VALUES (?, ?, ?, ?, ?)", provider, subject, id, email, ctx.now),
  ]);
  return id;
}

export async function completeSignup(
  ctx: Ctx,
  accountId: string,
  input: { username: string; displayName: string; birthday: string; locale: string; inviteCode?: string; termsVersion?: string | null },
): Promise<boolean> {
  const minAge = await ctx.config.get<number>("age.min_signup", CONFIG_DEFAULTS["age.min_signup"]);
  if (ageOn(input.birthday, new Date(ctx.now)) < minAge) throw new AppError("age_restricted", "below minimum sign-up age");
  const db = ctx.db.get("core");
  await accounts.assertUsernameFree(ctx, input.username, { exceptId: accountId });
  // features.signupOpen off: sign-up needs the invite code of an active person (referrals)
  const features = await ctx.config.get<{ signupOpen?: boolean }>("features", {});
  if (
    features.signupOpen === false &&
    !(input.inviteCode && (await one(db, "SELECT 1 FROM invite_codes c JOIN accounts a ON a.id = c.account_id WHERE c.code = ? AND a.kind = 'human' AND a.status = 'active' AND a.id <> ?", input.inviteCode, accountId)))
  )
    throw new AppError("invite_required");
  const done = await run(
    db,
    // NSFW shows uncovered by default (product decision 2026-12-16); minors always hide (nsfwDisplayOf)
    "UPDATE accounts SET username = ?, display_name = ?, birthday = ?, locale = ?, terms_version = ?, terms_accepted_at = ?, nsfw_display = 'show', status = 'active', updated_at = ? WHERE id = ? AND status = 'pending'",
    input.username,
    input.displayName,
    input.birthday,
    input.locale,
    input.termsVersion ?? null,
    input.termsVersion ? ctx.now : null,
    ctx.now,
    accountId,
  );
  if (!done.meta.changes) return false;
  await ctx.jobs.dispatch({ type: "search.index", postId: `account:${accountId}` });
  return true;
}

export interface IssuedSession {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  expiresIn: number;
}

/**
 * staff: a console session, 1 signed in with the email code (or Google) alone, 2 with a second factor too. Only
 * console sessions put the staff role into their access tokens, so an app session never reaches /api/v1/admin.
 */
export async function issueSession(ctx: Ctx, accountId: string, secret: string, meta: { userAgent?: string; country?: string; staff?: 1 | 2 }): Promise<IssuedSession> {
  const acct = await one<{ tier: number; verified: string | null; role: StaffRole | null; status: string }>(ctx.db.get("core"), "SELECT tier, verified, role, status FROM accounts WHERE id = ?", accountId);
  const sid = newId(ctx.now);
  const refresh = `${sid}.${randomToken(32)}`;
  await run(
    ctx.db.get("core"),
    "INSERT INTO sessions (id, account_id, token_hash, user_agent, country, staff, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    sid,
    accountId,
    await sha256Hex(refresh),
    meta.userAgent?.slice(0, 200) ?? null,
    meta.country ?? null,
    meta.staff ?? 0,
    ctx.now,
    ctx.now,
    ctx.now + REFRESH_TTL_SEC * 1000,
  );
  await recordActive(ctx, accountId);
  const accessToken = await signToken(
    {
      sub: accountId,
      sid,
      aud: "access",
      exp: Math.floor(ctx.now / 1000) + ACCESS_TTL_SEC,
      tier: acct ? effectiveTier(acct.tier, acct.verified) : 0,
      role: meta.staff ? (acct?.role ?? undefined) : undefined,
      ...(acct?.status === "suspended" ? { sus: true as const } : {}),
    },
    secret,
  );
  return { accessToken, refreshToken: refresh, sessionId: sid, expiresIn: ACCESS_TTL_SEC };
}

/**
 * Refresh with rotation: the old refresh token dies immediately, limiting the value of a stolen one. role is the staff
 * role for a console session (null for an app session); staff its level (see issueSession).
 */
export async function refreshSession(ctx: Ctx, refreshToken: string, secret: string): Promise<IssuedSession & { accountId: string; role: StaffRole | null; staff: 0 | 1 | 2 }> {
  const sid = refreshToken.split(".")[0] ?? "";
  const db = ctx.db.primary("core");
  // One round trip to the primary for the session and its account (the primary can be far from the caller)
  const row = await one<{ account_id: string; token_hash: string; expires_at: number; revoked_at: number | null; last_used_at: number; staff: 0 | 1 | 2; tier: number; verified: string | null; role: StaffRole | null; status: string | null }>(
    db,
    `SELECT s.account_id, s.token_hash, s.expires_at, s.revoked_at, s.last_used_at, s.staff, a.tier, a.verified, a.role, a.status
       FROM sessions s LEFT JOIN accounts a ON a.id = s.account_id WHERE s.id = ?`,
    sid,
  );
  if (!row || row.revoked_at || row.expires_at < ctx.now) throw new AppError("unauthorized");
  if (!safeEqual(row.token_hash, await sha256Hex(refreshToken))) {
    // Replay of a rotated token: revoke the whole session
    await run(db, "UPDATE sessions SET revoked_at = ? WHERE id = ?", ctx.now, sid);
    throw new AppError("unauthorized");
  }
  const acct = row;
  // A suspended account keeps a session limited to its standing and appeals (the sus claim)
  if (!acct.status || acct.status === "deleted") throw new AppError("unauthorized");
  const next = `${sid}.${randomToken(32)}`;
  await run(db, "UPDATE sessions SET token_hash = ?, last_used_at = ? WHERE id = ?", await sha256Hex(next), ctx.now, sid);
  // The first refresh of a UTC day marks the account active for it (DAU); later ones skip the write.
  if (utcDay(row.last_used_at) !== utcDay(ctx.now)) await recordActive(ctx, row.account_id);
  const accessToken = await signToken(
    {
      sub: row.account_id,
      sid,
      aud: "access",
      exp: Math.floor(ctx.now / 1000) + ACCESS_TTL_SEC,
      tier: effectiveTier(acct.tier, acct.verified),
      role: row.staff ? (acct.role ?? undefined) : undefined,
      ...(acct.status === "suspended" ? { sus: true as const } : {}),
    },
    secret,
  );
  return { accessToken, refreshToken: next, sessionId: sid, expiresIn: ACCESS_TTL_SEC, accountId: row.account_id, role: row.staff ? acct.role : null, staff: row.staff };
}

/** Admin console gate: only active staff accounts may sign in there. Read from the primary so a revoked role takes effect at once. */
export async function staffAccount(ctx: Ctx, accountId: string): Promise<{ id: string; username: string | null; role: StaffRole }> {
  const a = await one<{ username: string | null; role: StaffRole | null; status: string }>(ctx.db.primary("core"), "SELECT username, role, status FROM accounts WHERE id = ?", accountId);
  if (!a?.role || a.status !== "active") throw new AppError("forbidden");
  return { id: accountId, username: a.username, role: a.role };
}

/**
 * Sign an account out everywhere (suspension): refresh fails at once, access tokens lapse within ACCESS_TTL_SEC. Signing
 * in again gives a suspended account a token for its standing and appeals only.
 */
export async function revokeAllSessions(ctx: Ctx, accountId: string): Promise<string[]> {
  const db = ctx.db.primary("core");
  const live = await many<{ id: string }>(db, "SELECT id FROM sessions WHERE account_id = ? AND revoked_at IS NULL AND expires_at > ?", accountId, ctx.now);
  await run(db, "UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL", ctx.now, accountId);
  return live.map((s) => s.id);
}

/**
 * Signed-in devices: live (not revoked, not expired) sessions, most recently used first. last_used_at moves on every
 * refresh, i.e. at most every ACCESS_TTL_SEC while the app is open. Cursor = (last_used_at, id)
 */
export async function sessions(ctx: Ctx, accountId: string, currentSessionId: string | null, cursor: string | undefined, limit: number): Promise<Page<SessionView>> {
  const c = decodeCursor(cursor);
  const rows = await many<{ id: string; user_agent: string | null; country: string | null; created_at: number; last_used_at: number }>(
    ctx.db.get("core"),
    `SELECT id, user_agent, country, created_at, last_used_at FROM sessions INDEXED BY sessions_account
      WHERE account_id = ? AND revoked_at IS NULL AND expires_at > ? ${c ? "AND (last_used_at, id) < (?, ?)" : ""}
      ORDER BY last_used_at DESC, id DESC LIMIT ?`,
    ...(c ? [accountId, ctx.now, Number(c[0]), c[1], limit + 1] : [accountId, ctx.now, limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      id: r.id,
      userAgent: r.user_agent,
      country: r.country,
      createdAt: new Date(r.created_at).toISOString(),
      lastUsedAt: new Date(r.last_used_at).toISOString(),
      current: r.id === currentSessionId,
    })),
    next: rows.length > limit && last ? encodeCursor([last.last_used_at, last.id]) : null,
  };
}

/** Revokes one session; false when it was not a live session of this account. */
export async function revokeSession(ctx: Ctx, accountId: string, sessionId: string): Promise<boolean> {
  const r = await run(ctx.db.get("core"), "UPDATE sessions SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL", ctx.now, sessionId, accountId);
  return !!r.meta.changes;
}

/** Revokes every other live session and returns their IDs (so their realtime connections can be closed). */
export async function revokeOtherSessions(ctx: Ctx, accountId: string, keepSessionId: string): Promise<string[]> {
  const rows = await many<{ id: string }>(
    ctx.db.get("core"),
    "UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND id <> ? AND revoked_at IS NULL AND expires_at > ? RETURNING id",
    ctx.now,
    accountId,
    keepSessionId,
    ctx.now,
  );
  return rows.map((r) => r.id);
}

/** Realtime ticket: valid 60 s, only usable to open a WebSocket */
export async function realtimeTicket(accountId: string, sessionId: string, secret: string, nowMs: number): Promise<string> {
  return signToken({ sub: accountId, sid: sessionId, aud: "rt", exp: Math.floor(nowMs / 1000) + 60 }, secret);
}
