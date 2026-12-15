/**
 * Stateless access tokens (HMAC-SHA256, a compact JWT-like format). Verification is a single HMAC,
 * with no database or KV lookups. Refresh tokens live in D1 and are revocable.
 * Keys are imported once per isolate.
 */
import { base64url, fromBase64url } from "./ids.ts";

export interface AccessClaims {
  /** Account ID */
  sub: string;
  /** Session ID (the refresh-token row, used for "sign out other devices") */
  sid: string;
  /** Expiry, epoch seconds */
  exp: number;
  /** Subscription tier, cached to avoid a lookup per request; tier changes force a refresh */
  tier?: number;
  /** Staff role (StaffRole in contracts); only console sessions carry it */
  role?: "admin" | "moderator" | "finance" | "config";
  /** Suspended account: the token reaches only the routes a suspended account keeps (standing and appeals) */
  sus?: true;
  /** Audience: access token, rt (realtime ticket) or 2fa (console sign-in waiting for a second factor) */
  aud: "access" | "rt" | "2fa";
}

const enc = new TextEncoder();
const keyCache = new Map<string, Promise<CryptoKey>>();

export function hmacKey(secret: string): Promise<CryptoKey> {
  let k = keyCache.get(secret);
  if (!k) {
    k = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    keyCache.set(secret, k);
  }
  return k;
}

export async function signToken(claims: AccessClaims, secret: string): Promise<string> {
  const body = base64url(enc.encode(JSON.stringify(claims)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(body)));
  return `${body}.${base64url(sig)}`;
}

export async function verifyToken(token: string, secret: string, aud: AccessClaims["aud"], nowSec = Math.floor(Date.now() / 1000)): Promise<AccessClaims | null> {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  let sig: Uint8Array;
  try {
    sig = fromBase64url(token.slice(dot + 1));
  } catch {
    return null;
  }
  // crypto.subtle.verify compares in constant time
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), sig, enc.encode(body));
  if (!ok) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(fromBase64url(body))) as AccessClaims;
    if (claims.aud !== aud || claims.exp < nowSec) return null;
    return claims;
  } catch {
    return null;
  }
}

/** Hex SHA-256, used to store refresh tokens and OTPs (never in plaintext) */
export async function sha256Hex(input: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(input)));
  let s = "";
  for (const b of d) s += b.toString(16).padStart(2, "0");
  return s;
}

/** The direct chat between two accounts: its id is derived from theirs, so opening it twice finds the same one. */
export async function dmConversationId(a: string, b: string): Promise<string> {
  return "dm-" + (await sha256Hex([a, b].sort().join(":"))).slice(0, 32);
}

/** Constant-time comparison of two equal-length strings */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
