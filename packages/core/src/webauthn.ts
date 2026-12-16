/**
 * WebAuthn relying-party checks for staff passkeys (W3C WebAuthn Level 2, sections 7.1 and 7.2), written against
 * WebCrypto so it runs on Workers. Attestation is requested as "none", so the attestation statement is not verified:
 * registration trusts the authenticator data it carries, as every "none" relying party does. Supported keys: ES256
 * (COSE -7) and RS256 (COSE -257). Every failure throws AppError("two_factor_invalid") with the reason as message.
 */
import { AppError } from "./errors.ts";
import { base64url, fromBase64url } from "./ids.ts";

export const ES256 = -7;
export const RS256 = -257;

export interface RelyingParty {
  /** Registrable domain the credential is scoped to (the console's hostname) */
  rpId: string;
  /** Exact origin the browser must report (scheme, host and port of the console) */
  origin: string;
}

export interface StoredCredential {
  /** base64url credential id */
  id: string;
  /** base64url COSE_Key */
  publicKey: string;
  alg: number;
  signCount: number;
}

const fail = (why: string): never => {
  throw new AppError("two_factor_invalid", why);
};

// ---------- CBOR (RFC 8949), the subset authenticators emit ----------

type Cbor = number | bigint | string | boolean | null | undefined | Uint8Array | Cbor[] | Map<Cbor, Cbor>;

/** Decodes one item at `pos`; returns it and the offset after it (the credential key is followed by extensions). */
export function decodeCbor(data: Uint8Array, pos = 0): [Cbor, number] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const need = (n: number) => {
    if (pos + n > data.length) fail("cbor truncated");
  };
  const arg = (info: number): number => {
    if (info < 24) return info;
    const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : fail("cbor length");
    need(size);
    const v = size === 1 ? view.getUint8(pos) : size === 2 ? view.getUint16(pos) : size === 4 ? view.getUint32(pos) : Number(view.getBigUint64(pos));
    pos += size;
    return v;
  };
  const item = (depth: number): Cbor => {
    if (depth > 16) fail("cbor nesting");
    need(1);
    const head = data[pos++]!;
    const major = head >> 5;
    const info = head & 31;
    switch (major) {
      case 0:
        return arg(info);
      case 1:
        return -1 - arg(info);
      case 2: {
        const n = arg(info);
        need(n);
        const b = data.slice(pos, pos + n);
        pos += n;
        return b;
      }
      case 3: {
        const n = arg(info);
        need(n);
        const s = new TextDecoder().decode(data.subarray(pos, pos + n));
        pos += n;
        return s;
      }
      case 4: {
        const n = arg(info);
        return Array.from({ length: n }, () => item(depth + 1));
      }
      case 5: {
        const n = arg(info);
        const m = new Map<Cbor, Cbor>();
        for (let i = 0; i < n; i++) {
          const k = item(depth + 1);
          m.set(k, item(depth + 1));
        }
        return m;
      }
      case 7:
        return info === 20 ? false : info === 21 ? true : info === 22 ? null : info === 23 ? undefined : fail("cbor simple value");
      default:
        return fail("cbor type");
    }
  };
  const v = item(0);
  return [v, pos];
}

// ---------- shared checks ----------

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

function checkClientData(clientDataJSON: Uint8Array, type: "webauthn.create" | "webauthn.get", challenge: string, rp: RelyingParty) {
  let c: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    c = JSON.parse(new TextDecoder().decode(clientDataJSON)) as typeof c;
  } catch {
    return fail("client data");
  }
  if (c.type !== type) fail("type");
  if (c.challenge !== challenge) fail("challenge");
  if (c.origin !== rp.origin) fail("origin");
  if (c.crossOrigin === true) fail("cross origin");
}

const UP = 0x01;
const AT = 0x40;

interface AuthData {
  rpIdHash: Uint8Array;
  flags: number;
  signCount: number;
  credentialId?: Uint8Array;
  publicKey?: Uint8Array;
}

function parseAuthData(a: Uint8Array): AuthData {
  if (a.length < 37) fail("authenticator data");
  const view = new DataView(a.buffer, a.byteOffset, a.byteLength);
  const out: AuthData = { rpIdHash: a.slice(0, 32), flags: a[32]!, signCount: view.getUint32(33) };
  if (out.flags & AT) {
    if (a.length < 55) fail("attested credential data");
    const len = view.getUint16(53);
    const start = 55 + len;
    if (start > a.length) fail("credential id");
    out.credentialId = a.slice(55, start);
    const [, end] = decodeCbor(a, start);
    out.publicKey = a.slice(start, end);
  }
  return out;
}

async function checkAuthData(a: AuthData, rp: RelyingParty) {
  if (!equalBytes(a.rpIdHash, await sha256(new TextEncoder().encode(rp.rpId)))) fail("rp id");
  if (!(a.flags & UP)) fail("user presence");
}

/** Imports a COSE_Key for signature checks; returns the algorithm it is bound to. */
async function importCose(cose: Uint8Array): Promise<{ key: CryptoKey; alg: number }> {
  const [m] = decodeCbor(cose);
  if (!(m instanceof Map)) return fail("cose key");
  const kty = m.get(1);
  const alg = m.get(3);
  if (alg === ES256 && kty === 2 && m.get(-1) === 1) {
    const x = m.get(-2);
    const y = m.get(-3);
    if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) fail("ec point");
    const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: base64url(x as Uint8Array), y: base64url(y as Uint8Array) }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return { key, alg };
  }
  if (alg === RS256 && kty === 3) {
    const n = m.get(-1);
    const e = m.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array) || n.length < 256) fail("rsa key");
    const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: base64url(n as Uint8Array), e: base64url(e as Uint8Array), alg: "RS256" }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    return { key, alg };
  }
  return fail("unsupported key");
}

/** ECDSA signatures arrive DER-encoded (SEQUENCE of two INTEGERs); WebCrypto takes r || s, 32 bytes each. */
export function derToRaw(der: Uint8Array): Uint8Array {
  let p = 0;
  const byte = () => (p < der.length ? der[p++]! : fail("signature"));
  if (byte() !== 0x30) fail("signature");
  let len = byte();
  if (len & 0x80) len = byte();
  if (len !== der.length - p) fail("signature");
  const int = () => {
    if (byte() !== 0x02) fail("signature");
    const n = byte();
    if (n < 1 || n > 33 || p + n > der.length) fail("signature");
    let v = der.subarray(p, p + n);
    p += n;
    while (v.length > 32 && v[0] === 0) v = v.subarray(1);
    if (v.length > 32) fail("signature");
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const raw = new Uint8Array(64);
  raw.set(int(), 0);
  raw.set(int(), 32);
  if (p !== der.length) fail("signature");
  return raw;
}

// ---------- ceremonies ----------

export interface RegistrationResponse {
  /** base64url, as the browser returns them */
  clientDataJSON: string;
  attestationObject: string;
}

/** Checks a navigator.credentials.create() answer against the challenge issued for it and returns the credential to store. */
export async function verifyRegistration(res: RegistrationResponse, challenge: string, rp: RelyingParty): Promise<StoredCredential> {
  checkClientData(fromBase64url(res.clientDataJSON), "webauthn.create", challenge, rp);
  const [att] = decodeCbor(fromBase64url(res.attestationObject));
  if (!(att instanceof Map)) return fail("attestation object");
  const raw = att.get("authData");
  if (!(raw instanceof Uint8Array)) return fail("authenticator data");
  const a = parseAuthData(raw);
  await checkAuthData(a, rp);
  if (!a.credentialId || !a.publicKey) return fail("no credential");
  const { alg } = await importCose(a.publicKey);
  return { id: base64url(a.credentialId), publicKey: base64url(a.publicKey), alg, signCount: a.signCount };
}

export interface AssertionResponse {
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

/**
 * Checks a navigator.credentials.get() answer made with a stored credential. Returns the new signature counter; a
 * counter that did not grow (when either side is non-zero) means a cloned authenticator and is refused.
 */
export async function verifyAssertion(res: AssertionResponse, cred: StoredCredential, challenge: string, rp: RelyingParty): Promise<{ signCount: number }> {
  const clientData = fromBase64url(res.clientDataJSON);
  checkClientData(clientData, "webauthn.get", challenge, rp);
  const authData = fromBase64url(res.authenticatorData);
  const a = parseAuthData(authData);
  await checkAuthData(a, rp);
  const { key, alg } = await importCose(fromBase64url(cred.publicKey));
  if (alg !== cred.alg) fail("algorithm");
  const signed = new Uint8Array(authData.length + 32);
  signed.set(authData);
  signed.set(await sha256(clientData), authData.length);
  const sig = fromBase64url(res.signature);
  const ok =
    alg === ES256
      ? await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(sig), signed)
      : await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, signed);
  if (!ok) fail("signature");
  if ((a.signCount !== 0 || cred.signCount !== 0) && a.signCount <= cred.signCount) fail("counter");
  return { signCount: a.signCount };
}
