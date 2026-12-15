/**
 * OIDC identity provider (this platform is the IdP). Creators are sent to the external drama studio,
 * which signs them in with their account here and delivers finished episodes back within the granted scopes.
 *
 * Supports authorization code + PKCE (S256), refresh tokens, and ES256 JWT id/access tokens verifiable via JWKS.
 * scope：openid profile email drama:read drama:write characters:read
 */
import { OIDC_SCOPES, type ConsentInfo, type OidcClientSecret, type OidcClientView, type OidcScope } from "@app/contracts";
import { AppError, base64url, fromBase64url, newId, randomToken, safeEqual, sha256Hex } from "@app/core";
import { many, one, run } from "@app/db";
import type { Ctx } from "../context.ts";

export const SUPPORTED_SCOPES = OIDC_SCOPES;
const CODE_TTL_MS = 5 * 60_000;
const ACCESS_TTL_SEC = 3600;

export interface OidcKeys {
  /** ES256 private key as a JWK JSON string, injected as a secret */
  privateJwk: string;
  issuer: string;
}

let keyPromise: Promise<{ key: CryptoKey; publicJwk: JsonWebKey; kid: string }> | null = null;
let keySource = "";

async function signingKey(keys: OidcKeys) {
  if (!keyPromise || keySource !== keys.privateJwk) {
    keySource = keys.privateJwk;
    keyPromise = (async () => {
      const jwk = JSON.parse(keys.privateJwk) as JsonWebKey & { kid?: string };
      const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
      const { d: _d, key_ops: _o, ...pub } = jwk;
      const kid = jwk.kid ?? (await sha256Hex(`${pub.x}.${pub.y}`)).slice(0, 16);
      return { key, publicJwk: { ...pub, kid, use: "sig", alg: "ES256" } as JsonWebKey, kid };
    })();
  }
  return keyPromise;
}

async function signJwt(keys: OidcKeys, payload: Record<string, unknown>): Promise<string> {
  const { key, kid } = await signingKey(keys);
  const enc = new TextEncoder();
  const head = base64url(enc.encode(JSON.stringify({ alg: "ES256", typ: "JWT", kid })));
  const body = base64url(enc.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${body}`)));
  return `${head}.${body}.${base64url(sig)}`;
}

export async function jwks(keys: OidcKeys) {
  const { publicJwk } = await signingKey(keys);
  return { keys: [publicJwk] };
}

export function discovery(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    userinfo_endpoint: `${issuer}/oauth/userinfo`,
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["ES256"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: SUPPORTED_SCOPES,
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
    claims_supported: ["sub", "name", "preferred_username", "picture", "email"],
  };
}

interface ClientRow { client_id: string; name: string; secret_hash: string | null; redirect_uris: string; scopes: string; first_party: number; created_at: number; disabled_at: number | null }

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  scope: string;
  state?: string;
  nonce?: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}

/** Called by the consent page: validates the request and returns the client name and scopes to show */
export async function validateAuthorize(ctx: Ctx, req: AuthorizeRequest): Promise<ConsentInfo> {
  const c = await one<ClientRow>(ctx.db.get("core"), "SELECT * FROM oidc_clients WHERE client_id = ?", req.clientId);
  if (!c || c.disabled_at) throw new AppError("bad_request", "unknown client");
  if (!(JSON.parse(c.redirect_uris) as string[]).includes(req.redirectUri)) throw new AppError("bad_request", "redirect_uri mismatch");
  if (req.codeChallengeMethod !== "S256" || req.codeChallenge.length < 43) throw new AppError("bad_request", "PKCE S256 required");
  const allowed = new Set(JSON.parse(c.scopes) as string[]);
  const scopes = req.scope.split(" ").filter(Boolean);
  if (!scopes.includes("openid") || scopes.some((s) => !allowed.has(s))) throw new AppError("bad_request", "invalid scope");
  return { clientName: c.name, scopes, firstParty: !!c.first_party };
}

/** User approved: issue a one-time code and return the redirect URL */
export async function approve(ctx: Ctx, accountId: string, req: AuthorizeRequest): Promise<string> {
  await validateAuthorize(ctx, req);
  const code = randomToken(32);
  await run(
    ctx.db.get("core"),
    "INSERT INTO oidc_codes (code_hash, client_id, account_id, redirect_uri, scope, nonce, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    await sha256Hex(code),
    req.clientId,
    accountId,
    req.redirectUri,
    req.scope,
    req.nonce ?? null,
    req.codeChallenge,
    ctx.now + CODE_TTL_MS,
  );
  const u = new URL(req.redirectUri);
  u.searchParams.set("code", code);
  if (req.state) u.searchParams.set("state", req.state);
  return u.toString();
}

async function authClient(ctx: Ctx, clientId: string, secret: string | null): Promise<ClientRow> {
  const c = await one<ClientRow>(ctx.db.primary("core"), "SELECT * FROM oidc_clients WHERE client_id = ?", clientId);
  if (!c || c.disabled_at) throw new AppError("unauthorized", "invalid_client");
  if (c.secret_hash) {
    if (!secret || !safeEqual(c.secret_hash, await sha256Hex(secret))) throw new AppError("unauthorized", "invalid_client");
  }
  return c;
}

async function tokens(ctx: Ctx, keys: OidcKeys, accountId: string, clientId: string, scope: string, nonce: string | null) {
  const nowSec = Math.floor(ctx.now / 1000);
  const acct = await one<{ username: string; display_name: string; avatar_key: string | null }>(ctx.db.get("core"), "SELECT username, display_name, avatar_key FROM accounts WHERE id = ?", accountId);
  const common = { iss: keys.issuer, sub: accountId, aud: clientId, iat: nowSec, exp: nowSec + ACCESS_TTL_SEC };
  const access = await signJwt(keys, { ...common, scope, token_use: "access", jti: newId(ctx.now) });
  const id = scope.split(" ").includes("openid")
    ? await signJwt(keys, { ...common, nonce: nonce ?? undefined, name: acct?.display_name, preferred_username: acct?.username, picture: acct?.avatar_key ? ctx.media.publicUrl(acct.avatar_key) : undefined })
    : undefined;
  return { access, id };
}

export async function exchangeCode(ctx: Ctx, keys: OidcKeys, input: { code: string; redirectUri: string; clientId: string; clientSecret: string | null; codeVerifier: string }) {
  await authClient(ctx, input.clientId, input.clientSecret);
  const db = ctx.db.primary("core");
  const hash = await sha256Hex(input.code);
  const row = await one<{ client_id: string; account_id: string; redirect_uri: string; scope: string; nonce: string | null; code_challenge: string; expires_at: number }>(db, "SELECT * FROM oidc_codes WHERE code_hash = ?", hash);
  await run(db, "DELETE FROM oidc_codes WHERE code_hash = ?", hash); // single use
  if (!row || row.expires_at < ctx.now || row.client_id !== input.clientId || row.redirect_uri !== input.redirectUri) throw new AppError("bad_request", "invalid_grant");
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.codeVerifier))));
  if (!safeEqual(challenge, row.code_challenge)) throw new AppError("bad_request", "invalid_grant");
  const refresh = randomToken(32);
  await run(db, "INSERT INTO oidc_grants (id, client_id, account_id, scope, refresh_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId(ctx.now), row.client_id, row.account_id, row.scope, await sha256Hex(refresh), ctx.now);
  const t = await tokens(ctx, keys, row.account_id, row.client_id, row.scope, row.nonce);
  return { access_token: t.access, id_token: t.id, refresh_token: refresh, token_type: "Bearer", expires_in: ACCESS_TTL_SEC, scope: row.scope };
}

export async function refresh(ctx: Ctx, keys: OidcKeys, input: { refreshToken: string; clientId: string; clientSecret: string | null }) {
  await authClient(ctx, input.clientId, input.clientSecret);
  const db = ctx.db.primary("core");
  const g = await one<{ id: string; account_id: string; scope: string; client_id: string; revoked_at: number | null }>(db, "SELECT * FROM oidc_grants WHERE refresh_hash = ?", await sha256Hex(input.refreshToken));
  if (!g || g.revoked_at || g.client_id !== input.clientId) throw new AppError("bad_request", "invalid_grant");
  const next = randomToken(32);
  await run(db, "UPDATE oidc_grants SET refresh_hash = ? WHERE id = ?", await sha256Hex(next), g.id);
  const t = await tokens(ctx, keys, g.account_id, g.client_id, g.scope, null);
  return { access_token: t.access, id_token: t.id, refresh_token: next, token_type: "Bearer", expires_in: ACCESS_TTL_SEC, scope: g.scope };
}

/** For resource endpoints (e.g. episode ingest): verify a presented access token */
export async function verifyAccessToken(keys: OidcKeys, token: string, nowSec = Math.floor(Date.now() / 1000)): Promise<{ sub: string; clientId: string; scopes: Set<string> } | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const { publicJwk } = await signingKey(keys);
  const pub = await crypto.subtle.importKey("jwk", publicJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, fromBase64url(parts[2]!), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) return null;
  const p = JSON.parse(new TextDecoder().decode(fromBase64url(parts[1]!))) as { sub: string; aud: string; exp: number; iss: string; scope: string; token_use: string };
  if (p.token_use !== "access" || p.exp < nowSec || p.iss !== keys.issuer) return null;
  return { sub: p.sub, clientId: p.aud, scopes: new Set(p.scope.split(" ")) };
}

export async function userinfo(ctx: Ctx, accountId: string, scopes: Set<string>) {
  const a = await one<{ username: string; display_name: string; avatar_key: string | null }>(ctx.db.get("core"), "SELECT username, display_name, avatar_key FROM accounts WHERE id = ?", accountId);
  if (!a) throw new AppError("not_found");
  const out: Record<string, unknown> = { sub: accountId };
  if (scopes.has("profile")) Object.assign(out, { name: a.display_name, preferred_username: a.username, picture: a.avatar_key ? ctx.media.publicUrl(a.avatar_key) : null });
  if (scopes.has("email")) {
    const e = await one<{ email: string | null }>(ctx.db.get("core"), "SELECT email FROM identities WHERE account_id = ? AND email IS NOT NULL LIMIT 1", accountId);
    out.email = e?.email ?? null;
  }
  if (scopes.has("characters:read")) {
    out.characters = await many<{ id: string; username: string; display_name: string }>(ctx.db.get("core"), "SELECT id, username, display_name FROM accounts WHERE owner_id = ? AND status = 'active'", accountId);
  }
  return out;
}

/** Partner API gate: access tokens are self-contained JWTs, so a disabled client is refused here until they expire. */
export async function assertClientActive(ctx: Ctx, clientId: string): Promise<void> {
  const c = await one<{ disabled_at: number | null }>(ctx.db.get("core"), "SELECT disabled_at FROM oidc_clients WHERE client_id = ?", clientId);
  if (!c || c.disabled_at) throw new AppError("unauthorized", "invalid_client");
}

// ---------- Admin: client registry ----------

function toClientView(c: ClientRow): OidcClientView {
  return {
    clientId: c.client_id,
    name: c.name,
    redirectUris: JSON.parse(c.redirect_uris) as string[],
    scopes: JSON.parse(c.scopes) as OidcScope[],
    firstParty: !!c.first_party,
    confidential: !!c.secret_hash,
    createdAt: c.created_at,
    disabledAt: c.disabled_at,
  };
}

/** Clients are few (one per partner studio), so the list is not paginated. */
export async function listClients(ctx: Ctx): Promise<OidcClientView[]> {
  const rows = await many<ClientRow>(ctx.db.primary("core"), "SELECT * FROM oidc_clients ORDER BY created_at DESC LIMIT 200");
  return rows.map(toClientView);
}

export async function createClient(ctx: Ctx, input: { name: string; redirectUris: string[]; scopes: OidcScope[]; confidential: boolean; firstParty: boolean }): Promise<OidcClientSecret> {
  const clientId = newId(ctx.now);
  const secret = input.confidential ? randomToken(32) : null;
  await run(
    ctx.db.primary("core"),
    "INSERT INTO oidc_clients (client_id, name, secret_hash, redirect_uris, scopes, first_party, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    clientId,
    input.name,
    secret ? await sha256Hex(secret) : null,
    JSON.stringify(input.redirectUris),
    JSON.stringify([...new Set(input.scopes)]),
    input.firstParty ? 1 : 0,
    ctx.now,
  );
  return { clientId, clientSecret: secret };
}

/** The old secret stops working at once. Public clients have no secret to rotate. */
export async function rotateSecret(ctx: Ctx, clientId: string): Promise<OidcClientSecret> {
  const secret = randomToken(32);
  const r = await run(ctx.db.primary("core"), "UPDATE oidc_clients SET secret_hash = ? WHERE client_id = ? AND secret_hash IS NOT NULL", await sha256Hex(secret), clientId);
  if (!r.meta.changes) throw new AppError("not_found");
  return { clientId, clientSecret: secret };
}

/** Disabling keeps existing grants, so re-enabling restores the studio's access without new consent. */
export async function setDisabled(ctx: Ctx, clientId: string, disabled: boolean): Promise<void> {
  const r = await run(ctx.db.primary("core"), "UPDATE oidc_clients SET disabled_at = ? WHERE client_id = ?", disabled ? ctx.now : null, clientId);
  if (!r.meta.changes) throw new AppError("not_found");
}
