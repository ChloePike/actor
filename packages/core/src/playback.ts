/**
 * Episode playback URLs. Episode HLS output lives in a private bucket under e/<episodeId>/ and is reachable
 * only through the web edge Worker at /play/<episodeId>/<token>/<file> (apps/web/src/edge/playback.ts).
 * The token sits in the path, not the query string, so the relative URIs inside the playlists
 * (variant playlists, segments) resolve under the same token and need no rewriting.
 */
import { base64url, fromBase64url } from "./ids.ts";
import { hmacKey } from "./tokens.ts";

/**
 * Short, so that a refund (which revokes the unlock) ends playback within minutes without any check at the edge. The
 * player renews the token through the API (GET /drama/episodes/:id/playback) before it runs out, and the API checks
 * access again each time; segments and playlists stay a single HMAC at the edge.
 */
export const PLAYBACK_TTL_SEC = 300;
/**
 * Poster tokens expire at the end of the next whole window, so a poster URL stays the same (and browser-cacheable) for
 * a window and works for one to two windows. An episode that is hidden (taken down, unpublished, series removed) gets
 * no new poster URL, so its old ones die within two windows.
 */
export const POSTER_WINDOW_SEC = 21_600;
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

/**
 * `<exp base36>.<HMAC(scope:exp)>`: grants whatever `scope` names until `exp` (epoch seconds). The scope carries a
 * prefix per use ("play:", "export:"), so a token for one use never verifies for another.
 */
export async function signScoped(secret: string, scope: string, exp: number): Promise<string> {
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(`${scope}:${exp}`)));
  return `${exp.toString(36)}.${base64url(sig)}`;
}

export async function verifyScoped(secret: string, scope: string, token: string, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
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
  return crypto.subtle.verify("HMAC", await hmacKey(secret), sig, enc.encode(`${scope}:${exp}`));
}

/** Token granting read access to every file of one episode until `exp` (epoch seconds). */
export function signPlayback(secret: string, episodeId: string, exp: number): Promise<string> {
  return signScoped(secret, `play:${episodeId}`, exp);
}

export function verifyPlayback(secret: string, episodeId: string, token: string, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  return verifyScoped(secret, `play:${episodeId}`, token, nowSec);
}

export function playbackPath(episodeId: string, token: string): string {
  return `/play/${episodeId}/${token}/${EPISODE_PLAYLIST}`;
}

/**
 * Posters are shown on locked episodes too, so any viewer of a visible episode gets one, but only through a token of
 * their own scope: a poster token opens the poster and nothing else, and a playback token does not open the poster.
 */
export function posterExpiry(nowSec: number): number {
  return (Math.floor(nowSec / POSTER_WINDOW_SEC) + 2) * POSTER_WINDOW_SEC;
}

export function signPoster(secret: string, episodeId: string, exp: number): Promise<string> {
  return signScoped(secret, `poster:${episodeId}`, exp);
}

export function verifyPoster(secret: string, episodeId: string, token: string, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  return verifyScoped(secret, `poster:${episodeId}`, token, nowSec);
}

export function posterPath(episodeId: string, token: string): string {
  return `/play/${episodeId}/${token}/${EPISODE_POSTER}`;
}

/** Maps a /play/ path to its object key in the private bucket; `poster` says which token scope the path needs. */
export function parsePlaybackPath(pathname: string): { episodeId: string; token: string; key: string; poster: boolean } | null {
  if (!pathname.startsWith("/play/")) return null;
  const [episodeId, token, ...file] = pathname.slice(6).split("/");
  if (!episodeId || !EPISODE_ID.test(episodeId)) return null;
  if (!token || file.length < 1 || file.length > 2 || !file.every((p) => FILE_PART.test(p))) return null;
  return { episodeId, token, key: `${episodePrefix(episodeId)}/${file.join("/")}`, poster: file.length === 1 && file[0] === EPISODE_POSTER };
}

/**
 * The web edge Worker keeps episode objects in its Cache API under this path on the site origin (by object key, not by
 * token). Purging this URL through the Cloudflare API clears it in every colo.
 */
export function episodeCachePath(key: string): string {
  return `/__episode-cache/${key}`;
}

/**
 * Account data exports live in the same private bucket under exports/<accountId>/<exportId>.json and are served by
 * the web edge Worker at /dl/<token>/<accountId>/<exportId>.json. The API hands out a short-lived token only to the
 * account itself, so an export is never reachable through a public URL.
 */
export const EXPORT_URL_TTL_SEC = 900;
/** Links are handed out for this long after the export was written; the R2 lifecycle rule on exports/ (scripts/provision.sh) deletes it then. */
export const EXPORT_RETENTION_DAYS = 7;
const EXPORT_ID = /^[0-9]{13}$/;

export function exportKey(accountId: string, exportId: string): string {
  return `exports/${accountId}/${exportId}.json`;
}

export function isExportId(exportId: string): boolean {
  return EXPORT_ID.test(exportId);
}

/** The export id is the time it was written (ms) */
export function exportExpired(exportId: string, nowMs: number): boolean {
  return Number(exportId) + EXPORT_RETENTION_DAYS * 86_400_000 <= nowMs;
}

export function signExport(secret: string, accountId: string, exportId: string, exp: number): Promise<string> {
  return signScoped(secret, `export:${exportKey(accountId, exportId)}`, exp);
}

export function verifyExport(secret: string, key: string, token: string, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  return verifyScoped(secret, `export:${key}`, token, nowSec);
}

export function exportPath(accountId: string, exportId: string, token: string): string {
  return `/dl/${token}/${accountId}/${exportId}.json`;
}

export function parseExportPath(pathname: string): { token: string; key: string } | null {
  const m = /^\/dl\/([0-9a-z]+\.[A-Za-z0-9_-]+)\/([0-9a-z]{20})\/([0-9]{13})\.json$/.exec(pathname);
  return m ? { token: m[1]!, key: exportKey(m[2]!, m[3]!) } : null;
}

/**
 * Objects of an AI block waiting for review are moved out of the public media bucket into the private bucket under
 * quarantine/<key> (an episode poster, already private, moves within that bucket). Only staff see them, through /q/<token>/<key> on the web edge Worker with a short-lived token the
 * API signs per object.
 */
export const QUARANTINE_URL_TTL_SEC = 900;

export function quarantineKey(key: string): string {
  return `quarantine/${key}`;
}

export function signQuarantine(secret: string, key: string, exp: number): Promise<string> {
  return signScoped(secret, `quarantine:${key}`, exp);
}

export function verifyQuarantine(secret: string, key: string, token: string, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  return verifyScoped(secret, `quarantine:${key}`, token, nowSec);
}

export function quarantinePath(key: string, token: string): string {
  return `/q/${token}/${key}`;
}

/** Upload keys (u/<owner>/...) and episode posters (e/<episodeId>/poster.jpg) only, with no empty or dot segments */
export function parseQuarantinePath(pathname: string): { token: string; key: string } | null {
  const m = /^\/q\/([0-9a-z]+\.[A-Za-z0-9_-]+)\/(u\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+|e\/[0-9a-z]{20}\/poster\.jpg)$/.exec(pathname);
  if (!m || m[2]!.split("/").some((p) => p === "." || p === "..")) return null;
  return { token: m[1]!, key: m[2]! };
}
