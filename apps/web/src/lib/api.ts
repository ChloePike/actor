/**
 * HTTP client for /api/v1. Same origin, so no CORS preflights.
 * - Access token lives in memory only; the refresh token is an httpOnly cookie.
 * - D1 bookmarks are echoed back on every request so reads after writes are consistent.
 */
import type { MessageKey } from "@app/i18n";

const BOOKMARK = "x-d1-bookmark";
let accessToken: string | null = null;
let bookmark: string | null = null;
let refreshing: Promise<boolean> | null = null;
const listeners = new Set<(signedIn: boolean) => void>();

try {
  bookmark = sessionStorage.getItem(BOOKMARK);
} catch {
  /* storage unavailable */
}

const PENDING_UNTIL = "pendingPostsUntil";
const PENDING_WINDOW_MS = 2 * 60_000;

/** After a post goes out through the queue, reads ask the server to add the viewer's unwritten posts for a while */
export function holdPendingPosts(): void {
  try {
    localStorage.setItem(PENDING_UNTIL, String(Date.now() + PENDING_WINDOW_MS));
  } catch {
    /* storage unavailable */
  }
}

function pendingPostsOn(): boolean {
  try {
    return Number(localStorage.getItem(PENDING_UNTIL)) > Date.now();
  } catch {
    return false;
  }
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
  /** Catalog key for showing this error to the user. */
  get messageKey(): MessageKey {
    return `error.${this.code}` as MessageKey;
  }
}

/** The server answered that the viewer cannot have this (gone, taken down, private), unlike a failed connection or an ended session */
export const refused = (err: unknown): boolean => err instanceof ApiError && [403, 404, 410].includes(err.status);

/** Non-secret hint that a refresh cookie may exist (httpOnly, so JS cannot see it); visitors never call /auth/refresh */
const SIGNED_IN_HINT = "signedInHint";

/**
 * The access token (15 minutes) is kept across reloads, so a page load within its life skips the refresh round trip
 * to the primary. Script on the page could get one from /auth/refresh anyway, so storing it exposes nothing new.
 */
const STORED_TOKEN = "accessToken";

/** Tokens are `<base64url claims>.<signature>` (core signToken); nothing when unreadable */
function claims(token: string): { exp?: number; sub?: string } {
  try {
    return JSON.parse(atob(token.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: number; sub?: string };
  } catch {
    return {};
  }
}

function secondsLeft(token: string): number {
  const { exp } = claims(token);
  return exp ? exp - Date.now() / 1000 : 0;
}

/** Whose browser this is before any request, from the last token even when it ran out: null for a visitor, undefined when not known */
export function storedAccount(): string | null | undefined {
  try {
    if (!localStorage.getItem(SIGNED_IN_HINT)) return null;
    return claims(localStorage.getItem(STORED_TOKEN) ?? "").sub;
  } catch {
    return undefined;
  }
}

function storedToken(): string | null {
  try {
    const t = localStorage.getItem(STORED_TOKEN);
    return t && localStorage.getItem(SIGNED_IN_HINT) && secondsLeft(t) > 60 ? t : null;
  } catch {
    return null;
  }
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
  try {
    if (token) {
      localStorage.setItem(SIGNED_IN_HINT, "1");
      localStorage.setItem(STORED_TOKEN, token);
    } else {
      localStorage.removeItem(SIGNED_IN_HINT);
      localStorage.removeItem(STORED_TOKEN);
    }
  } catch {
    /* storage unavailable */
  }
  for (const l of listeners) l(!!token);
}

const OPEN_SIGN_IN = "open-sign-in";

/** Ask the shell to show the sign-in dialog over the current page. */
export function openSignIn(): void {
  window.dispatchEvent(new Event(OPEN_SIGN_IN));
}

export function onOpenSignIn(fn: () => void): () => void {
  window.addEventListener(OPEN_SIGN_IN, fn);
  return () => window.removeEventListener(OPEN_SIGN_IN, fn);
}

export function onAuthChange(fn: (signedIn: boolean) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function isSignedIn(): boolean {
  return !!accessToken;
}

/** The refresh that starts the app: the session and the route loaders share this one call */
let initial: Promise<boolean> | null = null;
export function initialRefresh(): Promise<boolean> {
  if (!initial) {
    const kept = storedToken();
    if (kept) adopt(kept);
    initial = kept ? Promise.resolve(true) : refresh();
  }
  return initial;
}

let seedMe: (me: unknown) => void = () => {};
/** The query cache registers itself here, so a refresh that returns the account view fills it */
export function onMeFromRefresh(fn: (me: unknown) => void): void {
  seedMe = fn;
}

export async function refresh(): Promise<boolean> {
  try {
    if (!localStorage.getItem(SIGNED_IN_HINT)) return false;
  } catch {
    return false;
  }
  refreshing ??= oneTabAtATime(exchange).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/**
 * Tabs share the refresh cookie and the server takes each token once (a second use revokes the session), so they take
 * turns; one that waited uses the token the other just stored.
 */
async function oneTabAtATime(run: () => Promise<boolean>): Promise<boolean> {
  if (!navigator.locks) return run();
  const before = storedToken();
  return navigator.locks.request("auth-refresh", () => {
    const now = storedToken();
    if (!now || now === before) return run();
    adopt(now);
    return true;
  });
}

/** A token already in storage: kept from before, from another tab, or from the early refresh in index.html */
function adopt(token: string): void {
  const boot = window as { bootMe?: unknown };
  if (boot.bootMe) seedMe(boot.bootMe);
  delete boot.bootMe;
  setAccessToken(token);
}

async function exchange(): Promise<boolean> {
  const ask = () => fetch("/api/v1/auth/refresh", { method: "POST", credentials: "same-origin" });
  let r = await ask();
  // Only 401 means the session is over; anything else is the server having a bad moment
  if (!r.ok && r.status !== 401) {
    await new Promise((done) => setTimeout(done, 1000));
    r = await ask();
  }
  if (!r.ok) {
    if (r.status === 401) setAccessToken(null);
    return false;
  }
  const j = (await r.json()) as { accessToken: string; me?: unknown };
  if (j.me) seedMe(j.me);
  setAccessToken(j.accessToken);
  return true;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Outlives the page (sent on page hide); sendBeacon cannot carry the bearer token */
  keepalive?: boolean;
}

/** Call an endpoint under /api/v1. */
export function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  return request<T>(`/api/v1${path}`, opts);
}

/** Writes a visitor may send; every other write needs an account */
const VISITOR_WRITES = /^\/(api\/v1\/(auth\/|announcements\/[^/]+\/seen$)|oauth\/)/;

/** Call any same-origin endpoint (e.g. /oauth/*) with auth, bookmarks and error handling. */
/** The answer index.html asked for while the code downloaded, once, and only for a visitor */
async function early(url: string): Promise<Response | undefined> {
  const boot = window as { early?: { url: string; res: Promise<Response | undefined> } };
  if (accessToken || boot.early?.url !== url) return undefined;
  const { res } = boot.early;
  delete boot.early;
  return res;
}

export async function request<T>(url: string, opts: RequestOptions = {}, retried = false): Promise<T> {
  // Until the start-up refresh settles, a signed-in browser's calls would go out as a visitor's (wrong lists, wrong
  // "is this me"); for a visitor it resolves at once
  if (!accessToken) await initialRefresh();
  // A visitor's write that needs an account never leaves the browser: the sign-in dialog opens instead
  // (background sends such as view batches fail quietly)
  if ((opts.method ?? "GET") !== "GET" && !accessToken && !VISITOR_WRITES.test(url) && !(await refresh())) {
    if (!opts.keepalive && !location.pathname.startsWith("/login")) openSignIn();
    throw new ApiError(401, "unauthorized", "unauthorized");
  }
  const headers: Record<string, string> = {};
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  if (bookmark) headers[BOOKMARK] = bookmark;
  if (pendingPostsOn()) headers["x-pending-posts"] = "1";
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;
  const res = (await early(url)) ?? await fetch(url, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    credentials: "same-origin",
    signal: opts.signal,
    keepalive: opts.keepalive,
  });
  const bm = res.headers.get(BOOKMARK);
  if (bm) {
    bookmark = bm;
    try {
      sessionStorage.setItem(BOOKMARK, bm);
    } catch {
      /* ignore */
    }
  }
  if (res.status === 401 && !retried && (await refresh())) return request<T>(url, opts, true);
  if (!res.ok) {
    let err: { code: string; message: string; details?: unknown } = { code: "internal", message: res.statusText };
    try {
      err = ((await res.json()) as { error: typeof err }).error;
    } catch {
      /* non-JSON error */
    }
    throw new ApiError(res.status, err.code, err.message, err.details);
  }
  if (res.status === 204) return undefined as T;
  // A 202 may carry a body (AI generations, chat asset requests) or none (admin jobs).
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
