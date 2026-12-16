/**
 * Staff second factors that need no third party: RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30 s steps, what every
 * authenticator app speaks), its RFC 4648 base32 secret, one-time recovery codes, and the sealing of secrets at rest
 * with a key derived from the STAFF_2FA_KEY secret.
 */
import { base64url, fromBase64url } from "./ids.ts";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let buf = 0;
  let bits = 0;
  for (const b of bytes) {
    buf = (buf << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(buf >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) out += B32[(buf << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Uint8Array {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (const ch of clean) {
    const v = B32.indexOf(ch);
    if (v < 0) throw new Error("not base32");
    buf = (buf << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((buf >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export const TOTP_STEP_SEC = 30;

export const totpStep = (nowMs: number) => Math.floor(nowMs / 1000 / TOTP_STEP_SEC);

/** RFC 4226 HOTP with HMAC-SHA1 */
export async function hotp(secret: Uint8Array, counter: number, digits = 6): Promise<string> {
  const msg = new Uint8Array(8);
  const view = new DataView(msg.buffer);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const off = mac[mac.length - 1]! & 15;
  const bin = ((mac[off]! & 0x7f) << 24) | (mac[off + 1]! << 16) | (mac[off + 2]! << 8) | mac[off + 3]!;
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const totpAt = (secret: Uint8Array, nowMs: number, digits = 6) => hotp(secret, totpStep(nowMs), digits);

/**
 * The step whose code matches, looking `window` steps either side of now (clock drift between phone and server),
 * or null. The caller stores the step and refuses it and every earlier one next time, so a code works once.
 */
export async function matchTotp(secret: Uint8Array, code: string, nowMs: number, window = 1): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const now = totpStep(nowMs);
  for (let d = -window; d <= window; d++) {
    if ((await hotp(secret, now + d)) === code) return now + d;
  }
  return null;
}

/** Key URI format read by authenticator apps (the console renders it as a QR code too) */
export function otpauthUri(secret: string, issuer: string, account: string): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${TOTP_STEP_SEC}`;
}

const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** Ten recovery codes like "k7mq-2xvp", about 40 bits each */
export function newRecoveryCodes(n = 10): string[] {
  return Array.from({ length: n }, () => {
    const r = crypto.getRandomValues(new Uint8Array(8));
    const s = [...r].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}

/** What a typed recovery code is compared as: lowercase, no spaces or dashes */
export const normalizeRecoveryCode = (code: string) => code.toLowerCase().replace(/[\s-]/g, "");

export interface SecretKeys {
  /** AES-GCM sealing of a secret stored at rest: base64url(iv).base64url(ciphertext) */
  seal(plain: Uint8Array): Promise<string>;
  open(sealed: string): Promise<Uint8Array>;
  /** Keyed hash (hex HMAC-SHA256) of a short secret such as a recovery code, so a database dump cannot brute-force it */
  hash(text: string): Promise<string>;
}

const keyCache = new Map<string, Promise<SecretKeys>>();

/** Keys derived (HKDF-SHA256) from the STAFF_2FA_KEY secret; one for sealing, one for hashing */
export function secretKeys(secret: string): Promise<SecretKeys> {
  let k = keyCache.get(secret);
  if (!k) {
    k = (async () => {
      const enc = new TextEncoder();
      const ikm = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
      const hkdf = (info: string) => ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode(info) });
      const [aes, mac] = await Promise.all([
        crypto.subtle.deriveKey(hkdf("staff-2fa seal"), ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
        crypto.subtle.deriveKey(hkdf("staff-2fa hash"), ikm, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]),
      ]);
      return {
        async seal(plain) {
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, plain));
          return `${base64url(iv)}.${base64url(ct)}`;
        },
        async open(sealed) {
          const [iv, ct] = sealed.split(".");
          return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64url(iv ?? "") }, aes, fromBase64url(ct ?? "")));
        },
        async hash(text) {
          const sig = new Uint8Array(await crypto.subtle.sign("HMAC", mac, enc.encode(text)));
          return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
        },
      };
    })();
    keyCache.set(secret, k);
  }
  return k;
}
