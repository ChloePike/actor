import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { BrowserContext } from "@playwright/test";
import { ADMIN, ADMIN_EMAIL, clientIp, JOBS_LOG, PREFIX, SESSION_FILE, WEB } from "./env.ts";

const APP_COOKIE = "sp_rt";
const ADMIN_COOKIE = "sp_admin_rt";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, readonly path: string) {
    super(`${path}: ${status} ${code}`);
  }
}

interface Stored {
  id: string;
  username: string;
  app?: string;
  admin?: string;
  /** Console second factor this suite enrolled (staff.require_2fa is on by default): base32 TOTP secret and unused recovery codes */
  totp?: string;
  totpStep?: number;
  recovery?: string[];
}

function readStore(): Record<string, Stored> {
  return existsSync(SESSION_FILE) ? (JSON.parse(readFileSync(SESSION_FILE, "utf8")) as Record<string, Stored>) : {};
}

function writeStored(email: string, patch: Partial<Stored>) {
  const all = readStore();
  all[email] = { ...(all[email] ?? { id: "", username: "" }), ...patch };
  mkdirSync(dirname(SESSION_FILE), { recursive: true });
  writeFileSync(SESSION_FILE, JSON.stringify(all, null, 2));
}

const logSize = () => (existsSync(JOBS_LOG) ? statSync(JOBS_LOG).size : 0);

/** Wait for the sign-in code mailed to `email` after byte offset `from` of the jobs log. */
export async function otpFor(email: string, from: number): Promise<string> {
  const re = new RegExp(`To: ${email.replace(/[.+]/g, "\\$&")}\\s+Subject: (\\d{6})`);
  for (let i = 0; i < 120; i++) {
    if (existsSync(JOBS_LOG)) {
      // `from` counts bytes and the log holds multi-byte text: slice the buffer, not the decoded string
      const m = readFileSync(JOBS_LOG).subarray(from).toString("utf8").match(re);
      if (m) return m[1]!;
    }
    await sleep(500);
  }
  throw new Error(`no sign-in code for ${email} in ${JOBS_LOG} (set E2E_JOBS_LOG)`);
}

function cookieValue(res: Response, name: string): string | undefined {
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const [k, ...v] = pair!.split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

async function http(method: string, path: string, opts: { token?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "accept-language": "en", ...clientIp(), ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.cookie) headers.cookie = opts.cookie;
  return fetch(WEB + "/api/v1" + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
}

async function fail(res: Response, path: string): Promise<never> {
  let code = res.statusText;
  try {
    code = ((await res.json()) as { error: { code: string } }).error.code;
  } catch {
    /* not JSON */
  }
  throw new HttpError(res.status, code, path);
}

/** Auth endpoints share a 10/min/IP limit with everything else on this machine: wait and retry on 429. */
async function authCall(path: string, body: unknown): Promise<Response> {
  for (let i = 0; ; i++) {
    const res = await http("POST", path, { body });
    if (res.status !== 429 || i >= 12) return res;
    await sleep(10_000);
  }
}

/** RFC 6238 code (SHA-1, 6 digits, 30 s) for a base32 secret */
function totpCode(secret: string, step: number): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/=+$/, "").toUpperCase()) bits += A.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", key).update(msg).digest();
  const o = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** A TOTP code for a step the API has not seen from this account yet (each step is accepted once) */
async function nextTotp(email: string, secret: string): Promise<string> {
  let step = Math.floor(Date.now() / 30_000);
  const last = readStore()[email]?.totpStep ?? 0;
  if (step <= last) {
    await sleep((last + 1) * 30_000 - Date.now() + 200);
    step = last + 1;
  }
  writeStored(email, { totpStep: step });
  return totpCode(secret, step);
}

/** The next TOTP code of a staff account the API helper enrolled (staffSession), for the console's UI step */
export async function staffTotp(email: string): Promise<string> {
  const secret = readStore()[email]?.totp;
  if (!secret) throw new Error(`no TOTP secret stored for ${email}; sign in through staffSession first`);
  return nextTotp(email, secret);
}

type SignIn = { accessToken: string; account: { id: string; username: string | null; needsSignup?: boolean } };

/** Second factor after the console's email step: TOTP (enrolled here on first use), else a stored recovery code */
async function staffSecondFactor(email: string, res: Response): Promise<{ res: Response; j: SignIn }> {
  const first = (await res.json()) as SignIn | { twoFactor: { ticket: string; mode: "verify" | "enrol"; methods: string[] } };
  if (!("twoFactor" in first)) return { res, j: first };
  const { ticket, mode } = first.twoFactor;
  const stored = readStore()[email];
  let path: string;
  let body: unknown;
  if (mode === "enrol") {
    const r = await authCall("/admin/auth/2fa/enrol/totp", { ticket });
    if (!r.ok) await fail(r, "/admin/auth/2fa/enrol/totp");
    const { secret } = (await r.json()) as { secret: string };
    writeStored(email, { totp: secret, totpStep: 0, recovery: [] });
    path = "/admin/auth/2fa/enrol/totp/confirm";
    body = { ticket, code: await nextTotp(email, secret) };
  } else if (stored?.totp) {
    path = "/admin/auth/2fa/verify";
    body = { ticket, method: "totp", code: await nextTotp(email, stored.totp) };
  } else if (stored?.recovery?.length) {
    path = "/admin/auth/2fa/verify";
    body = { ticket, method: "recovery", code: stored.recovery[0] };
    writeStored(email, { recovery: stored.recovery.slice(1) });
  } else {
    throw new Error(`${email} has console 2FA this suite did not enrol: have an admin reset it (Staff page) or turn off staff.require_2fa and remove the factor`);
  }
  const r = await authCall(path, body);
  if (!r.ok) await fail(r, path);
  const j = (await r.json()) as SignIn & { recoveryCodes?: string[] | null };
  if (j.recoveryCodes) writeStored(email, { recovery: j.recoveryCodes });
  return { res: r, j };
}

/** Email OTP sign-in through the API (app or admin console). */
async function otpSignIn(email: string, admin = false) {
  const base = admin ? "/admin/auth" : "/auth";
  const from = logSize();
  let res = await authCall(`${base}/email/start`, { email, turnstileToken: "e2e" });
  if (res.status !== 204) await fail(res, `${base}/email/start`);
  const code = await otpFor(email, from);
  res = await authCall(`${base}/email/verify`, { email, code });
  if (!res.ok) await fail(res, `${base}/email/verify`);
  let j: SignIn;
  if (admin) ({ res, j } = await staffSecondFactor(email, res));
  else j = (await res.json()) as SignIn;
  return { accessToken: j.accessToken, refresh: cookieValue(res, admin ? ADMIN_COOKIE : APP_COOKIE)!, account: j.account };
}

async function refreshWith(token: string, admin = false) {
  const path = admin ? "/admin/auth/refresh" : "/auth/refresh";
  const res = await http("POST", path, { cookie: `${admin ? ADMIN_COOKIE : APP_COOKIE}=${token}` });
  if (!res.ok) return null;
  const j = (await res.json()) as { accessToken: string; account: { id: string } };
  return { accessToken: j.accessToken, refresh: cookieValue(res, admin ? ADMIN_COOKIE : APP_COOKIE)! };
}

/** A signed-in account: API calls with its access token, and a refresh cookie the browser takes over. */
export class Session {
  constructor(
    readonly email: string,
    readonly id: string,
    readonly username: string,
    public accessToken: string,
    public refresh: string,
    readonly admin = false,
  ) {}

  private issuedAt = Date.now();

  /** Access tokens live 15 minutes: renew through the refresh token when this one is getting old. */
  async fresh(force = false): Promise<this> {
    if (!force && Date.now() - this.issuedAt < 10 * 60_000) return this;
    const r = await refreshWith(this.refresh, this.admin);
    if (!r) throw new Error(`session of ${this.email} was revoked; delete it from ${SESSION_FILE}`);
    this.accessToken = r.accessToken;
    this.refresh = r.refresh;
    this.issuedAt = Date.now();
    writeStored(this.email, this.admin ? { admin: r.refresh } : { app: r.refresh });
    return this;
  }

  async api<T = unknown>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    const res = await http(method, path, { token: this.accessToken, body, headers });
    if (!res.ok) await fail(res, `${method} ${path}`);
    if (res.status === 204 || res.status === 202) {
      const text = await res.text();
      return (text ? JSON.parse(text) : undefined) as T;
    }
    return (await res.json()) as T;
  }

  /** Hand the refresh token to a browser context; the browser rotates it from here on. */
  async attach(context: BrowserContext) {
    const url = new URL(this.admin ? ADMIN : WEB);
    await context.addCookies([
      {
        name: this.admin ? ADMIN_COOKIE : APP_COOKIE,
        value: this.refresh,
        domain: url.hostname,
        path: this.admin ? "/api/v1/admin/auth" : "/api/v1/auth",
        httpOnly: true,
        secure: true,
        sameSite: this.admin ? "Strict" : "Lax",
      },
    ]);
    // The app asks for a session only where someone signed in before (lib/api.ts); set once, so a sign-out in a test holds
    if (!this.admin) {
      await context.addInitScript(() => {
        if (localStorage.getItem("e2eAttached")) return;
        localStorage.setItem("e2eAttached", "1");
        localStorage.setItem("signedInHint", "1");
      });
    }
  }

  /** Keep the browser's latest refresh token for the next test (a replayed rotated token revokes the session). */
  async capture(context: BrowserContext) {
    const name = this.admin ? ADMIN_COOKIE : APP_COOKIE;
    const c = (await context.cookies()).find((x) => x.name === name);
    if (c?.value) {
      this.refresh = c.value;
      writeStored(this.email, this.admin ? { admin: c.value } : { app: c.value });
    }
  }
}

export interface AccountSpec {
  /** Stable accounts reuse `<prefix>.<key>@example.test` across runs; pass `email` for a one-off account. */
  key: string;
  email?: string;
  username?: string;
  birthday?: string;
  displayName?: string;
}

export const emailOf = (key: string) => `${PREFIX}.${key}@example.test`;
export const usernameOf = (key: string) => `${PREFIX}_${key}`.replace(/[^a-z0-9_]/g, "").slice(0, 32);

const live = new Map<string, Session>();

/**
 * A signed-in session for an account, created (signed up) on first use. Reuses the stored refresh token when it is
 * still valid, else signs in with an emailed code.
 */
export async function account(spec: AccountSpec): Promise<Session> {
  const email = spec.email ?? emailOf(spec.key);
  const cached = live.get(email);
  if (cached) return cached.fresh();
  const stored = readStore()[email];
  if (stored?.app) {
    const r = await refreshWith(stored.app);
    if (r) {
      writeStored(email, { app: r.refresh });
      const s = new Session(email, stored.id, stored.username, r.accessToken, r.refresh);
      live.set(email, s);
      return s;
    }
  }
  const signed = await otpSignIn(email);
  let { accessToken, refresh } = signed;
  let username = signed.account.username ?? "";
  if (signed.account.needsSignup) {
    username = spec.username ?? usernameOf(spec.key);
    const res = await http("POST", "/auth/signup", {
      token: accessToken,
      body: { username, displayName: spec.displayName ?? username, birthday: spec.birthday ?? "1995-05-05", locale: "en" },
    });
    if (res.status !== 204) await fail(res, "/auth/signup");
    // The access token's claims come from sign-in; refresh to pick up the finished account.
    const r = await refreshWith(refresh);
    if (!r) throw new Error(`refresh after sign-up failed for ${email}`);
    ({ accessToken, refresh } = r);
  }
  writeStored(email, { id: signed.account.id, username, app: refresh });
  const s = new Session(email, signed.account.id, username, accessToken, refresh);
  live.set(email, s);
  return s;
}

const liveAdmin = new Map<string, Session>();

/** Admin console session (separate cookie) for a staff account. */
export async function staffSession(email = ADMIN_EMAIL): Promise<Session> {
  const cached = liveAdmin.get(email);
  if (cached) return cached.fresh();
  const stored = readStore()[email];
  let s: Session | null = null;
  if (stored?.admin) {
    const r = await refreshWith(stored.admin, true);
    if (r) s = new Session(email, stored.id, stored.username, r.accessToken, r.refresh, true);
  }
  if (!s) {
    const signed = await otpSignIn(email, true);
    s = new Session(email, signed.account.id, signed.account.username ?? "", signed.accessToken, signed.refresh, true);
  }
  writeStored(email, { id: s.id, username: s.username, admin: s.refresh });
  liveAdmin.set(email, s);
  return s;
}

/** Forget a cached admin session (after a role change the console needs a fresh sign-in). */
export function dropStaffSession(email: string) {
  liveAdmin.delete(email);
  writeStored(email, { admin: undefined });
}
