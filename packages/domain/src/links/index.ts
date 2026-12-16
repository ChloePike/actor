/**
 * Outbound links in user content (posts, comments, bios, chat) go through `/l/<code>`, served by the web edge Worker.
 * Content keeps the original text. Reads look the links up by URL hash in one query and return a map from link to
 * short URL next to the item; links without a code yet are queued for the `links.shorten` job and render through
 * `/l?u=` until it has run. Our own origins are never wrapped.
 */
import { LINK_CACHE_TTL, extractUrls, hostMatches, isOwnHost, linkCacheKey, type AdminLinkQuery, type LinkCacheEntry, type AdminLinkView, type BlockedDomainsView, type LinkMap, type Page } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor } from "@app/core";
import { batch, many, one, placeholders, stmt } from "@app/db";
import * as v from "valibot";
import { CONFIG_DEFAULTS, setConfig } from "../config/index.ts";
import type { Ctx } from "../context.ts";

const CODE_LENGTH = 7;
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const MAX_PER_JOB = 50;
const BLOCKED_DOMAINS_MAX = 5000;

/** Hex SHA-256 of the normalized URL, first 32 chars: the unique key that makes one URL one code */
export async function urlHash(url: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url)));
  return Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A random base62 code (rejection sampling, no modulo bias) */
export function newCode(): string {
  let out = "";
  while (out.length < CODE_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(CODE_LENGTH * 2))) {
      if (b < 248 && out.length < CODE_LENGTH) out += BASE62[b % 62];
    }
  }
  return out;
}

/** Spread into a view: `{ links }` when the text has shortened links, else nothing */
export const withLinks = (map: LinkMap | undefined): { links?: LinkMap } => (map && Object.keys(map).length ? { links: map } : {});

export const shortPath = (code: string) => `/l/${code}`;

type LinkLookup = (text: string) => LinkMap | undefined;

/**
 * Short URLs for the links in `items`, one query for all of them. Returns a function that gives each text its own map
 * (undefined when it has no links or none is shortened yet). Links that have no code yet are queued for shortening,
 * the first author seen as their creator.
 */
export async function lookup(ctx: Ctx, items: ReadonlyArray<{ text: string; by?: string }>): Promise<LinkLookup> {
  const own = ctx.ownHosts ?? [];
  const perText = new Map<string, string[]>();
  const creator = new Map<string, string | undefined>();
  for (const { text, by } of items) {
    if (!text || perText.has(text)) continue;
    const urls = extractUrls(text).filter((u) => !isOwnHost(u, own));
    perText.set(text, urls);
    for (const u of urls) if (!creator.has(u)) creator.set(u, by);
  }
  if (!creator.size) return () => undefined;
  const urls = [...creator.keys()].slice(0, 100);
  const hashes = new Map<string, string>();
  for (const u of urls) hashes.set(await urlHash(u), u);
  const rows = await many<{ code: string; url_hash: string }>(ctx.db.get("content"), `SELECT code, url_hash FROM short_links WHERE url_hash IN (${placeholders(hashes.size)})`, ...hashes.keys());
  const codes = new Map<string, string>();
  for (const r of rows) {
    const u = hashes.get(r.url_hash);
    if (u) codes.set(u, shortPath(r.code));
  }
  const byCreator = new Map<string | undefined, string[]>();
  for (const u of urls) if (!codes.has(u)) byCreator.set(creator.get(u), [...(byCreator.get(creator.get(u)) ?? []), u]);
  if (byCreator.size) await ctx.jobs.dispatchMany([...byCreator].map(([creatorId, list]) => ({ type: "links.shorten" as const, urls: list.slice(0, MAX_PER_JOB), creatorId })));
  return (text) => {
    const map: LinkMap = {};
    for (const u of perText.get(text) ?? []) {
      const s = codes.get(u);
      if (s) map[u] = s;
    }
    return Object.keys(map).length ? map : undefined;
  };
}

/**
 * Give every URL a code (the job body). Already-shortened URLs keep theirs; invalid, over-long and own-origin ones
 * are skipped. A code clash is retried with a new code.
 */
export async function shorten(ctx: Ctx, urls: string[], creatorId: string | null | undefined, ownHosts: readonly string[]): Promise<number> {
  const clean = [...new Set(urls)].filter((u) => extractUrls(u).includes(u) && !isOwnHost(u, ownHosts)).slice(0, MAX_PER_JOB);
  const db = ctx.db.primary("content");
  let todo = new Map<string, string>();
  for (const u of clean) todo.set(await urlHash(u), u);
  let created = 0;
  for (let round = 0; round < 3 && todo.size; round++) {
    const res = await batch(
      db,
      [...todo].map(([hash, url]) =>
        stmt(db, "INSERT OR IGNORE INTO short_links (code, url, url_hash, host, creator_id, created_at) VALUES (?, ?, ?, ?, ?, ?)", newCode(), url, hash, new URL(url).hostname, creatorId ?? null, ctx.now),
      ),
    );
    created += res.reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
    const have = await many<{ code: string; url: string; url_hash: string }>(db, `SELECT code, url, url_hash FROM short_links WHERE url_hash IN (${placeholders(todo.size)})`, ...todo.keys());
    // The edge reads new codes from the public cache first (a miss there falls back to D1)
    const fresh = new Set([...todo.keys()].filter((_, i) => (res[i]?.meta?.changes ?? 0) > 0));
    if (ctx.publicCache) await Promise.all(have.filter((r) => fresh.has(r.url_hash)).map((r) => ctx.publicCache!.put(linkCacheKey(r.code), { u: r.url, b: 0 } satisfies LinkCacheEntry, LINK_CACHE_TTL).catch(() => {})));
    const done = new Set(have.map((r) => r.url_hash));
    todo = new Map([...todo].filter(([h]) => !done.has(h)));
  }
  return created;
}

// ---------- Console ----------

interface LinkRow {
  code: string;
  url: string;
  host: string;
  clicks: number;
  created_at: number;
  blocked_at: number | null;
}
const COLS = "code, url, host, clicks, created_at, blocked_at";

/** The blocked domain list: config antispam.text.domains, shared with the spam check */
export async function blockedDomains(ctx: Ctx): Promise<string[]> {
  const cfg = await ctx.config.get<{ domains?: string[] }>("antispam.text", CONFIG_DEFAULTS["antispam.text"]);
  return cfg.domains ?? [];
}

export function isDomainBlocked(host: string, domains: readonly string[]): boolean {
  return domains.some((d) => hostMatches(host, d));
}

/** Staff list: search by short code or by domain prefix, else top clicked, recent or blocked; cursor-paged */
export async function adminList(ctx: Ctx, input: v.InferOutput<typeof AdminLinkQuery>, limit: number): Promise<Page<AdminLinkView>> {
  const db = ctx.db.get("content");
  const c = decodeCursor(input.cursor);
  const q = input.q.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  let rows: LinkRow[];
  let next: (r: LinkRow) => Array<string | number>;
  if (q) {
    // A code is exact (and case-sensitive); anything else is a host prefix
    const byCode = /^[0-9A-Za-z]{6,12}$/.test(input.q) && !c ? await one<LinkRow>(db, `SELECT ${COLS} FROM short_links WHERE code = ?`, input.q) : null;
    const after = c ? ([decodeURIComponent(c[0] ?? ""), c[1] ?? ""] as const) : null;
    const found = await many<LinkRow>(
      db,
      `SELECT ${COLS} FROM short_links INDEXED BY short_links_host WHERE host >= ? AND host < ? ${after ? "AND (host, code) > (?, ?)" : ""} ORDER BY host, code LIMIT ?`,
      q,
      `${q}\u{10FFFF}`,
      ...(after ? [after[0], after[1], limit + 1] : [limit + 1]),
    );
    rows = byCode ? [byCode, ...found.filter((r) => r.code !== byCode.code)] : found;
    next = (r) => [encodeURIComponent(r.host), r.code];
  } else if (input.sort === "recent") {
    rows = await many<LinkRow>(db, `SELECT ${COLS} FROM short_links INDEXED BY short_links_recent ${c ? "WHERE (created_at, code) < (?, ?)" : ""} ORDER BY created_at DESC, code DESC LIMIT ?`, ...(c ? [Number(c[0]), c[1] ?? "", limit + 1] : [limit + 1]));
    next = (r) => [r.created_at, r.code];
  } else if (input.sort === "blocked") {
    rows = await many<LinkRow>(db, `SELECT ${COLS} FROM short_links INDEXED BY short_links_blocked WHERE blocked_at IS NOT NULL ${c ? "AND (blocked_at, code) < (?, ?)" : ""} ORDER BY blocked_at DESC, code DESC LIMIT ?`, ...(c ? [Number(c[0]), c[1] ?? "", limit + 1] : [limit + 1]));
    next = (r) => [r.blocked_at ?? 0, r.code];
  } else {
    rows = await many<LinkRow>(db, `SELECT ${COLS} FROM short_links INDEXED BY short_links_clicks ${c ? "WHERE (clicks, code) < (?, ?)" : ""} ORDER BY clicks DESC, code DESC LIMIT ?`, ...(c ? [Number(c[0]), c[1] ?? "", limit + 1] : [limit + 1]));
    next = (r) => [r.clicks, r.code];
  }
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const domains = await blockedDomains(ctx);
  return {
    items: page.map((r) => ({ code: r.code, url: r.url, host: r.host, clicks: r.clicks, createdAt: r.created_at, blockedAt: r.blocked_at, domainBlocked: isDomainBlocked(r.host, domains) }) satisfies AdminLinkView),
    next: more ? encodeCursor(next(page[page.length - 1]!)) : null,
  };
}

/** Block or unblock one link; the edge serves the blocked page once its cached answer expires */
export async function setBlocked(ctx: Ctx, code: string, blocked: boolean): Promise<AdminLinkView> {
  const db = ctx.db.primary("content");
  const r = await one<LinkRow>(db, `UPDATE short_links SET blocked_at = ? WHERE code = ? RETURNING ${COLS}`, blocked ? ctx.now : null, code);
  if (!r) throw new AppError("not_found");
  await ctx.publicCache?.put(linkCacheKey(r.code), { u: r.url, b: blocked ? 1 : 0 } satisfies LinkCacheEntry, LINK_CACHE_TTL);
  const domains = await blockedDomains(ctx);
  return { code: r.code, url: r.url, host: r.host, clicks: r.clicks, createdAt: r.created_at, blockedAt: r.blocked_at, domainBlocked: isDomainBlocked(r.host, domains) };
}

/** A domain as typed (bare host, or a URL): lowercase, no scheme, path, port or leading "www." / dot; null if it is no host */
export function domainOf(input: string): string | null {
  const s = input.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/^\.+|\.+$/g, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) || /^xn--/.test(s) ? s : null;
}

/** Add or remove a domain (and so its subdomains) in antispam.text.domains; returns the list */
export async function setDomainBlocked(ctx: Ctx, input: string, blocked: boolean, actorId: string): Promise<BlockedDomainsView & { domain: string }> {
  const domain = domainOf(input);
  if (!domain) throw new AppError("bad_request");
  const db = ctx.db.primary("core");
  const row = await one<{ value: string }>(db, "SELECT value FROM config WHERE key = 'antispam.text'");
  const current = { ...CONFIG_DEFAULTS["antispam.text"], ...(row ? (JSON.parse(row.value) as Partial<(typeof CONFIG_DEFAULTS)["antispam.text"]>) : {}) };
  const set = new Set(current.domains.map((d) => d.toLowerCase()));
  if (blocked) {
    if (set.size >= BLOCKED_DOMAINS_MAX) throw new AppError("bad_request");
    set.add(domain);
  } else {
    set.delete(domain);
  }
  const domains = [...set];
  await setConfig(db, "antispam.text", { ...current, domains }, actorId, ctx.now);
  return { domain, domains };
}
