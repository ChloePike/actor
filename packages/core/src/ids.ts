/**
 * Time-ordered IDs: 10 chars of base36 milliseconds + 10 random base36 chars.
 * Lexicographic order is time order, so IDs work as cursors and inserts append to the B-tree.
 */
const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

export function newId(now = Date.now()): string {
  const t = now.toString(36).padStart(10, "0");
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  let r = "";
  for (const b of bytes) r += ALPHABET[b % 36];
  return t + r;
}

/** CounterShard key of an episode; bare keys are post ids */
export function episodeCounterKey(episodeId: string): string {
  return `e:${episodeId}`;
}

/** CounterShard key of an episode comment; only its likes field is stored */
export function commentCounterKey(commentId: string): string {
  return `c:${commentId}`;
}

export function idTime(id: string): number {
  return parseInt(id.slice(0, 10), 36);
}

/** Numeric one-time code */
export function numericCode(digits = 6): string {
  const buf = crypto.getRandomValues(new Uint32Array(digits));
  let s = "";
  for (const n of buf) s += String(n % 10);
  return s;
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}
