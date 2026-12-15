/**
 * Episode playback URLs. Episode HLS output lives in a private bucket under e/<episodeId>/ and is reachable
 * only through the web edge Worker at /play/<episodeId>/<token>/<file> (apps/web/src/edge/playback.ts).
 * The token sits in the path, not the query string, so the relative URIs inside the playlists
 * (variant playlists, segments) resolve under the same token and need no rewriting.
 */
import { base64url, fromBase64url } from "./ids.ts";
import { hmacKey } from "./tokens.ts";

/** Long enough to watch a short episode with pauses; a stale URL is refreshed by refetching the episode list. */
export const PLAYBACK_TTL_SEC = 3600;
export const EPISODE_PLAYLIST = "master.m3u8";
export const EPISODE_POSTER = "poster.jpg";

const enc = new TextEncoder();
const EPISODE_ID = /^[0-9a-z]{20}$/;
const FILE_PART = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9]+)?$/;

export function episodePrefix(episodeId: string): string {
  return `e/${episodeId}`;
}

/**
 * Studio source uploads go to the same private bucket under src/<accountId>/. /play/ paths only map to e/<episodeId>/,
 * so sources are never served to anyone.
 */
export function episodeSourcePrefix(accountId: string): string {
  return `src/${accountId}/`;
}

export function isEpisodeSource(key: string): boolean {
  return key.startsWith("src/");
}

function message(episodeId: string, exp: number): Uint8Array {
  return enc.encode(`play:${episodeId}:${exp}`);
}

/** Token granting read access to every file of one episode until `exp` (epoch seconds). */
export async function signPlayback(secret: string, episodeId: string, exp: number): Promise<string> {
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), message(episodeId, exp)));
  return `${exp.toString(36)}.${base64url(sig)}`;
}

export async function verifyPlayback(secret: string, episodeId: string, token: string, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const exp = parseInt(token.slice(0, dot), 36);
  if (!Number.isSafeInteger(exp) || exp.toString(36) !== token.slice(0, dot) || exp < nowSec) return false;
  let sig: Uint8Array;
  try {
    sig = fromBase64url(token.slice(dot + 1));
  } catch {
    return false;
  }
  return crypto.subtle.verify("HMAC", await hmacKey(secret), sig, message(episodeId, exp));
}

export function playbackPath(episodeId: string, token: string): string {
  return `/play/${episodeId}/${token}/${EPISODE_PLAYLIST}`;
}

/** Posters are shown on locked episodes too, so they need no token. */
export function posterPath(episodeId: string): string {
  return `/play/${episodeId}/${EPISODE_POSTER}`;
}

/** Maps a /play/ path to its object key in the private bucket; token is null only for the poster. */
export function parsePlaybackPath(pathname: string): { episodeId: string; token: string | null; key: string } | null {
  if (!pathname.startsWith("/play/")) return null;
  const [episodeId, ...rest] = pathname.slice(6).split("/");
  if (!episodeId || !EPISODE_ID.test(episodeId)) return null;
  if (rest.length === 1 && rest[0] === EPISODE_POSTER) return { episodeId, token: null, key: `${episodePrefix(episodeId)}/${EPISODE_POSTER}` };
  const [token, ...file] = rest;
  if (!token || file.length < 1 || file.length > 2 || !file.every((p) => FILE_PART.test(p))) return null;
  return { episodeId, token, key: `${episodePrefix(episodeId)}/${file.join("/")}` };
}
