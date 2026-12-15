/**
 * HTTP client for /api/v1/admin. The console is served from its own origin, so every call is cross-origin
 * (the API allows CORS only on /api/v1/admin/*). Same token model as the web app: the access token lives in
 * memory only, the refresh token is an httpOnly cookie scoped to /api/v1/admin/auth. D1 bookmarks are echoed
 * back so reads after writes are consistent.
 */
import type { AdminTokenResponse } from "@app/contracts";
import type { MessageKey } from "@app/i18n";

const BASE = `${import.meta.env.VITE_API_ORIGIN ?? ""}/api/v1/admin`;
const BOOKMARK = "x-d1-bookmark";
let accessToken: string | null = null;
let bookmark: string | null = sessionStorage.getItem(BOOKMARK);
let refreshing: Promise<AdminTokenResponse | null> | null = null;
const listeners = new Set<(account: AdminTokenResponse["account"] | null) => void>();

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
  get messageKey(): MessageKey {
    return `error.${this.code}` as MessageKey;
  }
}

export function onAuthChange(fn: (account: AdminTokenResponse["account"] | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setSession(res: AdminTokenResponse | null): void {
  accessToken = res?.accessToken ?? null;
  for (const l of listeners) l(res?.account ?? null);
}

/** Rotates the refresh cookie; concurrent callers share one request. */
export function refresh(): Promise<AdminTokenResponse | null> {
  refreshing ??= (async () => {
    try {
      const r = await fetch(`${BASE}/auth/refresh`, { method: "POST", credentials: "include" });
      const res = r.ok ? ((await r.json()) as AdminTokenResponse) : null;
      setSession(res);
      return res;
    } catch {
      setSession(null);
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  headers?: Record<string, string>;
}

/** Raw call under /api/v1/admin: auth, bookmark, one refresh and retry on 401; error responses throw ApiError. */
async function send(path: string, opts: RequestOptions, retried = false): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers };
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  if (bookmark) headers[BOOKMARK] = bookmark;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const qs = opts.query ? new URLSearchParams(Object.entries(opts.query).filter((e): e is [string, string | number] => e[1] !== undefined && e[1] !== "").map(([k, v]) => [k, String(v)])).toString() : "";
  const res = await fetch(`${BASE}${path}${qs ? `?${qs}` : ""}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    credentials: "include",
  });
  const bm = res.headers.get(BOOKMARK);
  if (bm) {
    bookmark = bm;
    sessionStorage.setItem(BOOKMARK, bm);
  }
  if (res.status === 401 && !retried && !path.startsWith("/auth/") && (await refresh())) return send(path, opts, true);
  if (!res.ok) {
    let err = { code: "internal", message: res.statusText };
    try {
      err = ((await res.json()) as { error: typeof err }).error;
    } catch {
      /* non-JSON error */
    }
    throw new ApiError(res.status, err.code, err.message);
  }
  return res;
}

/** Call an endpoint under /api/v1/admin and parse its JSON answer. */
export async function adminApi<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await send(path, opts);
  if (res.status === 204 || res.status === 202) return undefined as T;
  return (await res.json()) as T;
}

/** Fetch a file endpoint (the bearer token rules out a plain link) and save it under `filename`. */
export async function adminDownload(path: string, query: RequestOptions["query"], filename: string): Promise<void> {
  const blob = await (await send(path, { query })).blob();
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url));
}
