/**
 * Staff two-factor sign-in for the admin console. After the email code (or Google), a staff member with factors
 * proves one of them: a code from an authenticator app (TOTP), a passkey, or a one-time recovery code. With
 * staff.require_2fa on, a staff member without factors must enrol one before any console session exists. Between the
 * two steps the console holds a ticket (a signed token, audience "2fa", 10 minutes) instead of a session.
 *
 * TOTP secrets are sealed and recovery codes hashed with keys derived from the STAFF_2FA_KEY secret (SecretKeys). A
 * TOTP code is accepted once: the step it belongs to is stored and that step and every earlier one are refused next
 * time. Code attempts are limited per account (`staff_2fa` in the UserHub rate counter).
 */
import type { PasskeyOptions, StaffSecurityView, TotpSetup, TwoFactorMethod } from "@app/contracts";
import {
  AppError,
  base32Encode,
  base64url,
  matchTotp,
  newId,
  newRecoveryCodes,
  normalizeRecoveryCode,
  otpauthUri,
  randomToken,
  signToken,
  verifyAssertion,
  verifyRegistration,
  verifyToken,
  type AssertionResponse,
  type RegistrationResponse,
  type RelyingParty,
  type SecretKeys,
} from "@app/core";
import { batch, many, one, run, stmt, type Db } from "@app/db";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";

const TICKET_TTL_SEC = 600;
const CHALLENGE_TTL_MS = 5 * 60_000;
const ATTEMPTS = { max: 5, restrictedMax: 5, windowMs: 10 * 60_000 };

export const requires2fa = (ctx: Ctx) => ctx.config.get<boolean>("staff.require_2fa", CONFIG_DEFAULTS["staff.require_2fa"]);

const core = (ctx: Ctx): Db => ctx.db.primary("core");

async function attempt(ctx: Ctx, accountId: string): Promise<void> {
  if (ctx.rate && !(await ctx.rate.hit(accountId, "staff_2fa", ATTEMPTS, ctx.now))) throw new AppError("rate_limited");
}

const invalid = (why: string): never => {
  throw new AppError("two_factor_invalid", why);
};

interface FactorRow {
  id: string;
  kind: "totp" | "passkey";
  name: string | null;
  secret: string | null;
  last_step: number | null;
  credential_id: string | null;
  public_key: string | null;
  alg: number | null;
  sign_count: number;
  last_used_at: number | null;
  created_at: number;
}

const enabled = (ctx: Ctx, accountId: string) => many<FactorRow>(core(ctx), "SELECT * FROM staff_factors WHERE account_id = ? AND enabled_at IS NOT NULL ORDER BY created_at", accountId);

const unusedCodes = async (ctx: Ctx, accountId: string) =>
  (await one<{ n: number }>(core(ctx), "SELECT COUNT(*) AS n FROM staff_recovery_codes WHERE account_id = ? AND used_at IS NULL", accountId))?.n ?? 0;

/**
 * What the sign-in needs after the first step: null (issue the session), verify (with the methods the account can
 * use) or enrol (required and none set up).
 */
export async function signInGate(ctx: Ctx, accountId: string): Promise<{ mode: "verify" | "enrol"; methods: TwoFactorMethod[] } | null> {
  const [factors, codes, required] = await Promise.all([enabled(ctx, accountId), unusedCodes(ctx, accountId), requires2fa(ctx)]);
  if (factors.length) {
    const methods: TwoFactorMethod[] = [];
    if (factors.some((f) => f.kind === "totp")) methods.push("totp");
    if (factors.some((f) => f.kind === "passkey")) methods.push("passkey");
    if (codes) methods.push("recovery");
    return { mode: "verify", methods };
  }
  return required ? { mode: "enrol", methods: [] } : null;
}

export const hasFactors = async (ctx: Ctx, accountId: string) => (await enabled(ctx, accountId)).length > 0;

export function signInTicket(accountId: string, secret: string, nowMs: number): Promise<string> {
  return signToken({ sub: accountId, sid: "", aud: "2fa", exp: Math.floor(nowMs / 1000) + TICKET_TTL_SEC }, secret);
}

/** The account a sign-in ticket names; unauthorized when it is forged or expired (the console starts over) */
export async function ticketAccount(ticket: string, secret: string, nowMs: number): Promise<string> {
  const claims = await verifyToken(ticket, secret, "2fa", Math.floor(nowMs / 1000));
  if (!claims) throw new AppError("unauthorized");
  return claims.sub;
}

/** Statements that replace the account's recovery codes with ten new ones; the codes are returned this once. */
async function codeStatements(ctx: Ctx, accountId: string, keys: SecretKeys): Promise<{ codes: string[]; stmts: D1PreparedStatement[] }> {
  const codes = newRecoveryCodes();
  const hashes = await Promise.all(codes.map((c) => keys.hash(`${accountId}:${normalizeRecoveryCode(c)}`)));
  const db = core(ctx);
  return {
    codes,
    stmts: [
      stmt(db, "DELETE FROM staff_recovery_codes WHERE account_id = ?", accountId),
      stmt(db, "INSERT INTO staff_recovery_codes (account_id, code_hash) SELECT ?, value FROM json_each(?)", accountId, JSON.stringify(hashes)),
    ],
  };
}

// ---------- Authenticator app ----------

/** A new secret to scan; replaces an unconfirmed one. One authenticator app per account: remove the old one first. */
export async function startTotp(ctx: Ctx, accountId: string, keys: SecretKeys, issuer: string, label: string): Promise<TotpSetup> {
  const db = core(ctx);
  if (await one(db, "SELECT 1 FROM staff_factors WHERE account_id = ? AND kind = 'totp' AND enabled_at IS NOT NULL", accountId)) throw new AppError("conflict");
  const raw = crypto.getRandomValues(new Uint8Array(20));
  const secret = base32Encode(raw);
  await batch(db, [
    stmt(db, "DELETE FROM staff_factors WHERE account_id = ? AND kind = 'totp' AND enabled_at IS NULL", accountId),
    stmt(db, "INSERT INTO staff_factors (id, account_id, kind, secret, created_at) VALUES (?, ?, 'totp', ?, ?)", newId(ctx.now), accountId, await keys.seal(raw), ctx.now),
  ]);
  return { secret, uri: otpauthUri(secret, issuer, label) };
}

/** Turns the shown secret on once a code from it checks out. The first factor comes with recovery codes. */
export async function confirmTotp(ctx: Ctx, accountId: string, keys: SecretKeys, code: string): Promise<{ recoveryCodes: string[] | null }> {
  await attempt(ctx, accountId);
  const db = core(ctx);
  const [pending, first] = await Promise.all([
    one<{ id: string; secret: string }>(db, "SELECT id, secret FROM staff_factors WHERE account_id = ? AND kind = 'totp' AND enabled_at IS NULL", accountId),
    hasFactors(ctx, accountId).then((x) => !x),
  ]);
  if (!pending) throw new AppError("not_found");
  const step = await matchTotp(await keys.open(pending.secret), code.replace(/\s/g, ""), ctx.now);
  if (step === null) return invalid("code");
  const recovery = first ? await codeStatements(ctx, accountId, keys) : null;
  const [on] = await batch(db, [
    stmt(db, "UPDATE staff_factors SET enabled_at = ?, last_step = ?, last_used_at = ? WHERE id = ? AND enabled_at IS NULL", ctx.now, step, ctx.now, pending.id),
    ...(recovery?.stmts ?? []),
  ]);
  if (!on?.meta.changes) return invalid("code");
  return { recoveryCodes: recovery?.codes ?? null };
}

export async function verifyTotp(ctx: Ctx, accountId: string, keys: SecretKeys, code: string): Promise<void> {
  await attempt(ctx, accountId);
  const f = await one<{ id: string; secret: string; last_step: number | null }>(
    core(ctx),
    "SELECT id, secret, last_step FROM staff_factors WHERE account_id = ? AND kind = 'totp' AND enabled_at IS NOT NULL",
    accountId,
  );
  if (!f) return invalid("no authenticator");
  const step = await matchTotp(await keys.open(f.secret), code.replace(/\s/g, ""), ctx.now);
  if (step === null || (f.last_step !== null && step <= f.last_step)) return invalid("code");
  // The step guard in the WHERE clause makes two concurrent uses of one code race to a single winner
  const r = await run(core(ctx), "UPDATE staff_factors SET last_step = ?, last_used_at = ? WHERE id = ? AND (last_step IS NULL OR last_step < ?)", step, ctx.now, f.id, step);
  if (!r.meta.changes) invalid("code");
}

export async function useRecoveryCode(ctx: Ctx, accountId: string, keys: SecretKeys, code: string): Promise<void> {
  await attempt(ctx, accountId);
  const hash = await keys.hash(`${accountId}:${normalizeRecoveryCode(code)}`);
  const r = await run(core(ctx), "UPDATE staff_recovery_codes SET used_at = ? WHERE account_id = ? AND code_hash = ? AND used_at IS NULL", ctx.now, accountId, hash);
  if (!r.meta.changes) invalid("recovery code");
}

// ---------- Passkeys ----------

/**
 * A single-use challenge for navigator.credentials.create() (register: the account's passkeys are excluded) or .get()
 * (authenticate: only the account's passkeys are allowed).
 */
export async function passkeyOptions(ctx: Ctx, accountId: string, purpose: "register" | "authenticate", rp: RelyingParty, user: { name: string; displayName: string }): Promise<PasskeyOptions> {
  const db = core(ctx);
  const creds = (await enabled(ctx, accountId)).flatMap((f) => (f.kind === "passkey" && f.credential_id ? [f.credential_id] : []));
  if (purpose === "authenticate" && !creds.length) throw new AppError("not_found");
  const id = newId(ctx.now);
  const challenge = randomToken(32);
  await batch(db, [
    stmt(db, "DELETE FROM staff_webauthn_challenges WHERE expires_at < ?", ctx.now),
    stmt(db, "INSERT INTO staff_webauthn_challenges (id, account_id, purpose, challenge, expires_at) VALUES (?, ?, ?, ?, ?)", id, accountId, purpose, challenge, ctx.now + CHALLENGE_TTL_MS),
  ]);
  return {
    challengeId: id,
    challenge,
    rpId: rp.rpId,
    user: purpose === "register" ? { id: base64url(new TextEncoder().encode(accountId)), ...user } : null,
    credentialIds: creds,
    timeoutMs: CHALLENGE_TTL_MS,
  };
}

async function takeChallenge(ctx: Ctx, accountId: string, id: string, purpose: "register" | "authenticate"): Promise<string> {
  const rows = await many<{ challenge: string }>(
    core(ctx),
    "DELETE FROM staff_webauthn_challenges WHERE id = ? AND account_id = ? AND purpose = ? AND expires_at > ? RETURNING challenge",
    id,
    accountId,
    purpose,
    ctx.now,
  );
  return rows[0]?.challenge ?? invalid("challenge");
}

export async function addPasskey(
  ctx: Ctx,
  accountId: string,
  keys: SecretKeys,
  rp: RelyingParty,
  input: { challengeId: string; name: string; credential: RegistrationResponse },
): Promise<{ recoveryCodes: string[] | null }> {
  const db = core(ctx);
  const challenge = await takeChallenge(ctx, accountId, input.challengeId, "register");
  const cred = await verifyRegistration(input.credential, challenge, rp);
  const [taken, first] = await Promise.all([one(db, "SELECT 1 FROM staff_factors WHERE credential_id = ?", cred.id), hasFactors(ctx, accountId).then((x) => !x)]);
  if (taken) throw new AppError("conflict");
  const recovery = first ? await codeStatements(ctx, accountId, keys) : null;
  await batch(db, [
    stmt(
      db,
      "INSERT INTO staff_factors (id, account_id, kind, name, credential_id, public_key, alg, sign_count, enabled_at, created_at) VALUES (?, ?, 'passkey', ?, ?, ?, ?, ?, ?, ?)",
      newId(ctx.now),
      accountId,
      input.name,
      cred.id,
      cred.publicKey,
      cred.alg,
      cred.signCount,
      ctx.now,
      ctx.now,
    ),
    ...(recovery?.stmts ?? []),
  ]);
  return { recoveryCodes: recovery?.codes ?? null };
}

export async function verifyPasskey(ctx: Ctx, accountId: string, rp: RelyingParty, input: { challengeId: string; credential: AssertionResponse & { id: string } }): Promise<void> {
  await attempt(ctx, accountId);
  const challenge = await takeChallenge(ctx, accountId, input.challengeId, "authenticate");
  const f = await one<FactorRow>(
    core(ctx),
    "SELECT * FROM staff_factors WHERE credential_id = ? AND account_id = ? AND kind = 'passkey' AND enabled_at IS NOT NULL",
    input.credential.id,
    accountId,
  );
  if (!f?.public_key || f.alg === null) return invalid("credential");
  const { signCount } = await verifyAssertion(input.credential, { id: f.credential_id!, publicKey: f.public_key, alg: f.alg, signCount: f.sign_count }, challenge, rp);
  const r = await run(core(ctx), "UPDATE staff_factors SET sign_count = ?, last_used_at = ? WHERE id = ? AND sign_count = ?", signCount, ctx.now, f.id, f.sign_count);
  if (!r.meta.changes) invalid("counter");
}

// ---------- Security page ----------

export async function securityView(ctx: Ctx, accountId: string): Promise<StaffSecurityView> {
  const [factors, codes, required] = await Promise.all([enabled(ctx, accountId), unusedCodes(ctx, accountId), requires2fa(ctx)]);
  const totp = factors.find((f) => f.kind === "totp");
  return {
    required,
    totp: totp ? { id: totp.id, createdAt: totp.created_at, lastUsedAt: totp.last_used_at } : null,
    passkeys: factors.filter((f) => f.kind === "passkey").map((f) => ({ id: f.id, name: f.name ?? "", createdAt: f.created_at, lastUsedAt: f.last_used_at })),
    recoveryCodesLeft: codes,
  };
}

/** Removes one of the staff member's own factors. The last one cannot go while 2FA is required; when it goes, so do the recovery codes. */
export async function removeFactor(ctx: Ctx, accountId: string, factorId: string): Promise<void> {
  const factors = await enabled(ctx, accountId);
  if (!factors.some((f) => f.id === factorId)) throw new AppError("not_found");
  const last = factors.length === 1;
  if (last && (await requires2fa(ctx))) throw new AppError("two_factor_required");
  const db = core(ctx);
  await batch(db, [
    stmt(db, "DELETE FROM staff_factors WHERE id = ? AND account_id = ?", factorId, accountId),
    ...(last ? [stmt(db, "DELETE FROM staff_recovery_codes WHERE account_id = ?", accountId)] : []),
  ]);
}

/** Ten new recovery codes; the old ones stop working */
export async function regenerateRecoveryCodes(ctx: Ctx, accountId: string, keys: SecretKeys): Promise<string[]> {
  if (!(await hasFactors(ctx, accountId))) throw new AppError("bad_request");
  const { codes, stmts } = await codeStatements(ctx, accountId, keys);
  await batch(core(ctx), stmts);
  return codes;
}

/**
 * An admin resets another staff member's factors (lost phone and codes): everything goes, and their console sessions
 * end, so the next sign-in enrols again when 2FA is required. Their app sessions are untouched.
 */
export async function resetFactors(ctx: Ctx, accountId: string): Promise<void> {
  const db = core(ctx);
  await batch(db, [
    stmt(db, "DELETE FROM staff_factors WHERE account_id = ?", accountId),
    stmt(db, "DELETE FROM staff_recovery_codes WHERE account_id = ?", accountId),
    stmt(db, "DELETE FROM staff_webauthn_challenges WHERE account_id = ?", accountId),
    stmt(db, "UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND staff > 0 AND revoked_at IS NULL", ctx.now, accountId),
  ]);
}
