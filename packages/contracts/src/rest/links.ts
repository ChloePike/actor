import * as v from "valibot";

/** Longest URL we shorten or follow; longer ones stay plain text */
export const LINK_MAX_LENGTH = 2048;
/** Distinct links looked up per text */
export const LINKS_PER_TEXT = 10;
export const LINK_CODE = /^[0-9A-Za-z]{6,12}$/;

/** Public cache (KV) key of a code's answer `{ u: url, b: 1 when blocked }`, written by the shorten job and by staff blocking */
export const linkCacheKey = (code: string) => `v1:link:${code}`;
export const LINK_CACHE_TTL = 30 * 86_400;
export interface LinkCacheEntry {
  u: string;
  b: 0 | 1;
}

/** Where the redirect lives; `/l/<code>` for a short link, `/l?u=<url>` when none exists yet */
export const LINK_PATH = "/l";

/**
 * The canonical form of a link target: http or https only, no credentials, a host with a dot, lowercase host, default
 * port and trailing dot dropped, at most LINK_MAX_LENGTH. Null when the input is not such a URL. A bare "www." host
 * gets https. The same function runs in the API, the jobs Worker, the edge Worker and the web app, so a key of the
 * `links` map is always what the client computes from the text.
 */
export function normalizeUrl(raw: string): string | null {
  let s = raw.trim();
  if (!s || s.length > LINK_MAX_LENGTH) return null;
  if (/^www\./i.test(s)) s = `https://${s}`;
  if (!/^https?:\/\//i.test(s)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return null;
  const host = u.hostname.replace(/\.$/, "");
  if (!host.includes(".") || host.startsWith(".") || host.includes("..")) return null;
  u.hostname = host;
  const out = u.href;
  return out.length > LINK_MAX_LENGTH ? null : out;
}

/** Normalized link in a text -> short URL; links not shortened yet are absent and fall back to `linkHref` */
export type LinkMap = Record<string, string>;

export interface LinkSpan {
  /** Offsets of the matched text in the input */
  start: number;
  end: number;
  /** The normalized target, the key into a `links` map */
  url: string;
}

// A link ends at whitespace, an angle bracket or quote, or CJK text and punctuation (no space follows a CJK sentence).
const CANDIDATE = /(?:https?:\/\/|\bwww\.)[^\s<>"'`\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]+/gi;
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

const count = (s: string, ch: string) => s.split(ch).length - 1;

/** Sentence punctuation after a link is not part of it; a closing bracket stays when the URL opened it ("/a_(b)") */
function trimTail(raw: string): string {
  for (;;) {
    const last = raw[raw.length - 1];
    if (!last || !".,;:!?)]}".includes(last)) return raw;
    const open = CLOSERS[last];
    if (open && count(raw, open) >= count(raw, last)) return raw;
    raw = raw.slice(0, -1);
  }
}

/** Links in a text, in order (at most `max`); candidates that do not normalize are skipped */
export function linkSpans(text: string, max = 100): LinkSpan[] {
  const out: LinkSpan[] = [];
  if (!text.includes("http") && !/www\./i.test(text)) return out;
  for (const m of text.matchAll(CANDIDATE)) {
    const raw = trimTail(m[0]);
    const url = normalizeUrl(raw);
    if (!url) continue;
    out.push({ start: m.index, end: m.index + raw.length, url });
    if (out.length >= max) break;
  }
  return out;
}

/** Distinct normalized links of a text, in order */
export function extractUrls(text: string, max = LINKS_PER_TEXT): string[] {
  return [...new Set(linkSpans(text).map((s) => s.url))].slice(0, max);
}

/** Same-origin href for a link: its short URL from the item's `links` map, else the redirect with the target in the query */
export function linkHref(url: string, links?: Record<string, string>): string {
  return links?.[url] ?? `${LINK_PATH}?u=${encodeURIComponent(url)}`;
}

/** True when the host is `own` or a subdomain of it ("a.b.com" matches "b.com") */
export function hostMatches(host: string, domain: string): boolean {
  const h = host.toLowerCase();
  const d = domain.toLowerCase().replace(/^\./, "");
  return !!d && (h === d || h.endsWith(`.${d}`));
}

/** Which of a text's links are ours, so they are never wrapped: exact host match against the given hosts */
export function isOwnHost(url: string, ownHosts: readonly string[]): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return ownHosts.some((o) => o.toLowerCase() === h);
  } catch {
    return false;
  }
}

/** Hostnames of origin URLs ("https://app.example.com" -> "app.example.com"); unparsable and empty ones are dropped */
export function originHosts(origins: ReadonlyArray<string | undefined>): string[] {
  return origins.flatMap((o) => {
    try {
      return o ? [new URL(o).hostname.toLowerCase()] : [];
    } catch {
      return [];
    }
  });
}

/** Addresses of a page of short links, for the staff screen */
export const AdminLinkQuery = v.object({
  sort: v.optional(v.picklist(["clicks", "recent", "blocked"]), "clicks"),
  /** A short code, or a domain (prefix) */
  q: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(100)), ""),
  cursor: v.optional(v.string()),
});
export type AdminLinkSort = v.InferOutput<typeof AdminLinkQuery>["sort"];
export const SetLinkBlocked = v.object({ blocked: v.boolean() });
export const SetDomainBlocked = v.object({ domain: v.pipe(v.string(), v.trim(), v.maxLength(253)), blocked: v.boolean() });

export interface AdminLinkView {
  code: string;
  url: string;
  host: string;
  clicks: number;
  createdAt: number;
  /** null when the link works */
  blockedAt: number | null;
  /** The link's host (or a parent domain) is on the antispam.text blocked list */
  domainBlocked: boolean;
}

/** GET /admin/links/domains: the blocked domain list (antispam.text.domains) */
export interface BlockedDomainsView {
  domains: string[];
}
