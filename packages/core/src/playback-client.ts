/**
 * Playback URL helpers for the player (apps/web lib/hls.ts). No crypto here, so the SPA bundles none of the signing code
 * in playback.ts.
 */
/** Epoch seconds a token read from a /play/ path expires at, or null when it is not a token (the player renews by it). */
export function tokenExpiry(token: string): number | null {
  const dot = token.indexOf(".");
  const head = token.slice(0, dot);
  const exp = parseInt(head, 36);
  return dot > 0 && Number.isSafeInteger(exp) && exp.toString(36) === head ? exp : null;
}

/** The player renews its playback URL once the token has less than this left */
export const PLAYBACK_RENEW_MARGIN_SEC = 60;

/** Whether the token in a playback URL (absolute or a path) runs out within the renewal margin */
export function playbackRenewDue(url: string, nowSec: number): boolean {
  const token = new URL(url, "http://local").pathname.split("/")[3];
  const exp = token ? tokenExpiry(token) : null;
  return exp !== null && exp - nowSec <= PLAYBACK_RENEW_MARGIN_SEC;
}

/**
 * `url` (any file of the episode, resolved from an older playlist) under the token of `current`, the latest playback
 * URL: the player rewrites every request this way, so a renewal needs no reload. Other URLs are returned as they are.
 */
export function withPlaybackToken(url: string, current: string): string {
  const u = new URL(url, "http://local");
  const parts = u.pathname.split("/");
  const token = new URL(current, "http://local").pathname.split("/")[3];
  if (parts[1] !== "play" || parts.length < 5 || !token) return url;
  parts[3] = token;
  return url.replace(u.pathname, parts.join("/"));
}
