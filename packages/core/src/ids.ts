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

/** CounterShard key of a boosted post's promoted impressions on a UTC day; flushed into the running boost (views field) */
export function boostCounterKey(postId: string, now: number): string {
  return `b:${postId}:${new Date(now).toISOString().slice(0, 10)}`;
}

/** CounterShard key of a short link's clicks (views field); flushed into content short_links */
export function linkClickKey(code: string): string {
  return `l:${code}`;
}

/** CounterShard key of an episode comment; only its likes field is stored */
export function commentCounterKey(commentId: string): string {
  return `c:${commentId}`;
}

/** CounterShard key of a dashboard metric for a UTC day ("YYYY-MM-DD"); flushed into core stats_daily */
export function statCounterKey(day: string, metric: string): string {
  return `s:${day}:${metric}`;
}

/** Lowest id created at `t` or later, for "since" filters on id-ordered indexes */
export function idFloor(t: number): string {
  return Math.max(0, t).toString(36).padStart(10, "0");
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

const COUNTER_SHARDS = 64;

/** The CounterShard Durable Object that holds a post's live counters; every Worker that bumps or reads them uses this */
export function counterShardOf(postId: string): string {
  let h = 0;
  for (let i = 0; i < postId.length; i++) h = (h * 31 + postId.charCodeAt(i)) | 0;
  return `shard-${Math.abs(h) % COUNTER_SHARDS}`;
}

/**
 * CounterShard key of new one-to-one chats someone started with an account; flushed (views field) into that
 * account's running boost, if any
 */
export function boostChatKey(accountId: string): string {
  return `m:${accountId}`;
}
