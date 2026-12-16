/**
 * Outbound links in user content (/l/<code>, /l?u=<url>): one hop at the edge. A code resolves to its target through
 * the public cache (KV `PUBLIC_CACHE`, written by the shorten job and by staff blocking) or, on a miss, the D1 replica,
 * that answer cached 60 s in the Cache API (a block or unblock takes about a minute to show). Clicks are
 * counted in CounterShard (key l:<code>), flushed into D1 every few seconds, never one write per click.
 *
 * 302 to the target, except: a link staff blocked or whose domain is on the antispam.text list shows a "blocked"
 * page; with config links.interstitial a "you are leaving" page; /l?u= (a link not shortened yet, so anyone can type
 * one) always shows that page and never redirects by itself, so it cannot be used as an open redirect. Unknown code:
 * 404 page.
 */
import { LINK_CODE, hostMatches, isOwnHost, linkCacheKey, normalizeUrl, originHosts, type LinkCacheEntry } from "@app/contracts";
import { counterShardOf, linkClickKey } from "@app/core";
import { createT, resolveLocale, type Translate } from "@app/i18n";

const CODE_TTL_SECONDS = 60;
const MISS_TTL_SECONDS = 15;
const CONFIG_TTL_MS = 30_000;

export type LinkEnv = Pick<Env, "DB_CORE" | "DB_CONTENT" | "COUNTERS" | "MEDIA_ORIGIN" | "SITE_NAME"> & { PUBLIC_CACHE?: KVNamespace };

/** KV serves a key from the colo cache this long (the minimum KV allows), as for the other public snapshots */
const KV_READ_TTL = 60;

interface LinkConfig {
  domains: string[];
  interstitial: boolean;
}

interface Stored {
  url: string | null;
  blocked: boolean;
}

const configs = new WeakMap<object, { at: number; value: LinkConfig }>();

async function readConfig(env: LinkEnv): Promise<LinkConfig> {
  const hit = configs.get(env.DB_CORE);
  if (hit && Date.now() - hit.at < CONFIG_TTL_MS) return hit.value;
  const rows = await env.DB_CORE.withSession("first-unconstrained")
    .prepare("SELECT key, value FROM config WHERE key IN ('antispam.text', 'links.interstitial')")
    .all<{ key: string; value: string }>();
  const value: LinkConfig = { domains: [], interstitial: false };
  for (const r of rows.results) {
    try {
      const parsed: unknown = JSON.parse(r.value);
      if (r.key === "links.interstitial") value.interstitial = parsed === true;
      else if (parsed && typeof parsed === "object" && Array.isArray((parsed as { domains?: unknown }).domains)) value.domains = (parsed as { domains: unknown[] }).domains.filter((d): d is string => typeof d === "string");
    } catch {
      // A malformed row keeps the default
    }
  }
  configs.set(env.DB_CORE, { at: Date.now(), value });
  return value;
}

async function readCode(env: LinkEnv, code: string, cache: Cache, origin: string, ctx: ExecutionContext): Promise<Stored> {
  // The public cache (KV) holds every code the shorten job made; the Cache API and the replica cover the rest
  const kv = await env.PUBLIC_CACHE?.get<LinkCacheEntry>(linkCacheKey(code), { type: "json", cacheTtl: KV_READ_TTL }).catch(() => null);
  if (kv) return { url: kv.u, blocked: kv.b === 1 };
  const key = new Request(`${origin}/__l/${code}`);
  const hit = await cache.match(key);
  if (hit) return hit.json();
  const row = await env.DB_CONTENT.withSession("first-unconstrained").prepare("SELECT url, blocked_at FROM short_links WHERE code = ?").bind(code).first<{ url: string; blocked_at: number | null }>();
  const stored: Stored = row ? { url: row.url, blocked: row.blocked_at !== null } : { url: null, blocked: false };
  ctx.waitUntil(cache.put(key, Response.json(stored, { headers: { "cache-control": `public, max-age=${row ? CODE_TTL_SECONDS : MISS_TTL_SECONDS}` } })));
  return stored;
}

function lang(request: Request): Translate {
  return createT(resolveLocale(request.headers.get("accept-language")?.split(",")[0]?.trim()));
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const CSS = `
:root{color-scheme:dark light;--bg:#000;--surface:#16161a;--text:#f5f5f5;--muted:#8e8e93;--border:#3a3a3e;--primary:#f5f5f5;--on-primary:#000;--link:#7cd4ff}
@media (prefers-color-scheme:light){:root{--bg:#fff;--surface:#f1f1f3;--text:#0f0f10;--muted:#65656b;--border:#cfcfd4;--primary:#0f0f10;--on-primary:#fff;--link:#0b78c2}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:var(--bg);color:var(--text);font:400 15px/22px system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif}
main{width:100%;max-width:420px;background:var(--surface);border:1px solid var(--border);border-radius:20px;padding:24px}
h1{margin:0 0 8px;font-size:20px;line-height:28px;font-weight:700}p{margin:0 0 16px;color:var(--muted)}
.target{margin:0 0 16px;padding:12px;border:1px solid var(--border);border-radius:12px;word-break:break-all;color:var(--text)}.target b{display:block}.target small{color:var(--muted)}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 20px;border-radius:999px;background:var(--primary);color:var(--on-primary);font-weight:700;text-decoration:none;max-width:100%;word-break:break-all}
.back{color:var(--link);text-decoration:none}.btn+.back{margin-left:12px}
`;

function page(request: Request, env: LinkEnv, status: number, title: string, body: string): Response {
  const t = lang(request);
  const lng = resolveLocale(request.headers.get("accept-language")?.split(",")[0]?.trim());
  const site = env.SITE_NAME;
  const html = `<!doctype html><html lang="${esc(lng)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>${esc(title)} · ${esc(site)}</title><style>${CSS}</style></head><body><main><h1>${esc(title)}</h1>${body}<a class="back" href="/">${esc(t("links.back", { site }))}</a></main></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" } });
}

function notFound(request: Request, env: LinkEnv): Response {
  const t = lang(request);
  return page(request, env, 404, t("links.notFound.title"), `<p>${esc(t("links.notFound.text"))}</p>`);
}

function blockedPage(request: Request, env: LinkEnv): Response {
  const t = lang(request);
  return page(request, env, 403, t("links.blocked.title"), `<p>${esc(t("links.blocked.text"))}</p>`);
}

function leavingPage(request: Request, env: LinkEnv, url: string): Response {
  const t = lang(request);
  const host = new URL(url).hostname;
  const body = `<p>${esc(t("links.leaving.text", { site: env.SITE_NAME }))}</p><p class="target"><b>${esc(host)}</b><small>${esc(url)}</small></p><a class="btn" href="${esc(url)}" rel="noopener noreferrer nofollow ugc">${esc(t("links.leaving.continue", { domain: host }))}</a>`;
  return page(request, env, 200, t("links.leaving.title", { site: env.SITE_NAME }), body);
}

function redirect(url: string): Response {
  return new Response(null, { status: 302, headers: { location: url, "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" } });
}

/** Serves /l/<code> and /l?u=<url>; `cache` is the Cache API (a parameter so tests can pass a fake) */
export async function serveLink(request: Request, env: LinkEnv, ctx: ExecutionContext, cache: Cache = caches.default): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  const url = new URL(request.url);
  const own = [url.hostname, ...originHosts([env.MEDIA_ORIGIN])];
  const code = url.pathname.startsWith("/l/") ? url.pathname.slice(3) : null;
  const typed = code === null ? url.searchParams.get("u") : null;

  let target: string | null;
  let staffBlocked = false;
  let direct = false;
  if (code !== null) {
    if (!LINK_CODE.test(code)) return notFound(request, env);
    const stored = await readCode(env, code, cache, url.origin, ctx);
    target = stored.url ? normalizeUrl(stored.url) : null;
    staffBlocked = stored.blocked;
  } else {
    target = typed ? normalizeUrl(typed) : null;
    // Our own pages (a wrapped link pasted twice) pass through; everything else is confirmed by the visitor
    direct = !!target && isOwnHost(target, own);
  }
  if (!target) return notFound(request, env);

  const config = await readConfig(env);
  if (staffBlocked || config.domains.some((d) => hostMatches(new URL(target).hostname, d))) return blockedPage(request, env);
  // Count the click once the visitor is on their way; HEAD (link checkers, previews) does not count
  if (code !== null && request.method === "GET") {
    const key = linkClickKey(code);
    ctx.waitUntil(env.COUNTERS.getByName(counterShardOf(key)).bump(key, "views", 1));
  }
  if (direct || (code !== null && !config.interstitial)) return redirect(target);
  return leavingPage(request, env, target);
}
