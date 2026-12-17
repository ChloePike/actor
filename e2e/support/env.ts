import { randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";

/** Where the running stack is. Defaults match `infra/dev.ts` (DEV_PORTS). */
export const WEB = process.env.E2E_BASE_URL ?? "http://localhost:5173";
export const ADMIN = process.env.E2E_ADMIN_URL ?? "http://localhost:5174";

/**
 * The jobs dev server prints every sign-in mail ("To: <email>" then "Subject: <code> ...") to its terminal.
 * Point this at a file that receives that output, e.g. `pnpm dev:jobs 2>&1 | tee /tmp/jobs.log`.
 */
export const JOBS_LOG = process.env.E2E_JOBS_LOG ?? "/tmp/jobs.log";

/** An existing admin staff account (see docs/dev.md, "To make an account staff"); the admin specs sign in with it. */
export const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "carol@example.test";

/** Prefix of the accounts the suite creates and reuses across runs. */
export const PREFIX = (process.env.E2E_PREFIX ?? "e2e").toLowerCase();

/** Cached sessions (refresh tokens) per account, so reruns do not hit the auth rate limit (10/min/IP). */
export const SESSION_FILE = fileURLToPath(new URL("../.auth/sessions.json", import.meta.url));

/** Unique suffix for names created by this run. */
export const RUN = Date.now().toString(36);

/** A client address of its own: the suite signs in more accounts than one address may ask codes for in an hour */
export const clientIp = () => ({ "cf-connecting-ip": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}` });
