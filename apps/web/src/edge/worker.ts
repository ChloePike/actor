import { serveExport } from "./download.ts";
import { serveLink } from "./link.ts";
import { servePlayback } from "./playback.ts";
import { serveQuarantine } from "./quarantine.ts";

/**
 * Runs only for share links (/u/:username, /p/:id, /s/:id), episode media (/play/*, see playback.ts), account
 * exports (/dl/*, see download.ts), outbound link redirects (/l, /l/*, see link.ts) and objects held for AI block review (/q/*, see quarantine.ts). Fetches the static index.html,
 * injects meta tags and a plain-text summary for crawlers, and caches the result at the edge.
 * The SPA still boots normally on top of it; nothing is hydrated server-side.
 */
const TTL_SECONDS = 300;

interface Meta {
  title: string;
  description: string;
  image: string | null;
  type: "profile" | "article" | "video.tv_show";
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

async function lookup(env: Env, path: string): Promise<Meta | null> {
  const [, kind, id] = path.split("/");
  if (!id) return null;
  const media = (key: string | null) => (key ? `${env.MEDIA_ORIGIN}/${key}` : null);
  if (kind === "u") {
    const a = await env.DB_CORE.withSession("first-unconstrained")
      .prepare("SELECT username, display_name, bio, avatar_key, kind FROM accounts WHERE username = ? AND status = 'active'")
      .bind(decodeURIComponent(id).toLowerCase())
      .first<{ username: string; display_name: string; bio: string; avatar_key: string | null; kind: string }>();
    if (!a) return null;
    const ai = a.kind === "character" ? " · AI" : "";
    return { title: `${a.display_name} (@${a.username})${ai}`, description: a.bio, image: media(a.avatar_key), type: "profile" };
  }
  if (kind === "p") {
    const p = await env.DB_CONTENT.withSession("first-unconstrained")
      .prepare("SELECT author_id, text, media, nsfw FROM posts WHERE id = ? AND status = 'published' AND visibility = 'public'")
      .bind(id)
      .first<{ author_id: string; text: string; media: string; nsfw: number }>();
    if (!p) return null;
    // Posts of private accounts and non-public posts never go into link previews (the response is cached and shown to anyone).
    const author = await env.DB_CORE.withSession("first-unconstrained").prepare("SELECT is_private FROM accounts WHERE id = ? AND status = 'active'").bind(p.author_id).first<{ is_private: number }>();
    if (!author || author.is_private) return null;
    const first = (JSON.parse(p.media) as Array<{ key: string; kind: string; poster?: string }>)[0];
    // Never put NSFW media into link previews.
    const image = p.nsfw || !first ? null : media(first.kind === "image" ? first.key : first.poster ?? null);
    return { title: p.text.slice(0, 70) || "Post", description: p.text.slice(0, 200), image, type: "article" };
  }
  if (kind === "s") {
    const s = await env.DB_CONTENT.withSession("first-unconstrained")
      .prepare("SELECT title, synopsis, cover_key, nsfw FROM series WHERE id = ? AND status <> 'removed'")
      .bind(id)
      .first<{ title: string; synopsis: string; cover_key: string | null; nsfw: number }>();
    if (!s) return null;
    return { title: s.title, description: s.synopsis, image: s.nsfw ? null : media(s.cover_key), type: "video.tv_show" };
  }
  return null;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/l" || url.pathname.startsWith("/l/")) return serveLink(request, env, ctx);
    if (url.pathname.startsWith("/play/")) return servePlayback(request, env, ctx);
    if (url.pathname.startsWith("/dl/")) return serveExport(request, env);
    if (url.pathname.startsWith("/q/")) return serveQuarantine(request, env);
    const cache = caches.default;
    const cacheKey = new Request(url.origin + url.pathname, { method: "GET" });
    const hit = await cache.match(cacheKey);
    if (hit) return hit;

    const shell = await env.ASSETS.fetch(new Request(new URL("/", url), request));
    // Meta tags are only for crawlers: a failed read serves the plain shell (not cached) instead of an error page
    const meta = await lookup(env, url.pathname).catch((e: unknown) => {
      console.warn("share lookup failed", e);
      return null;
    });
    if (!meta) return shell;

    const title = `${meta.title} · ${env.SITE_NAME}`;
    const tags = [
      `<meta property="og:title" content="${esc(title)}">`,
      `<meta property="og:description" content="${esc(meta.description)}">`,
      `<meta property="og:type" content="${meta.type}">`,
      `<meta property="og:url" content="${esc(url.origin + url.pathname)}">`,
      meta.image ? `<meta property="og:image" content="${esc(meta.image)}">` : "",
      `<link rel="canonical" href="${esc(url.origin + url.pathname)}">`,
    ].join("");

    const res = new HTMLRewriter()
      // The page's own tags go; its picture stays when the link has none
      .on('meta[property^="og:"]', { element: (e) => void ((meta.image || e.getAttribute("property") !== "og:image") && e.remove()) })
      .on("title", { element: (e) => void e.setInnerContent(title) })
      .on('meta[name="description"]', { element: (e) => void e.setAttribute("content", meta.description) })
      .on("head", { element: (e) => void e.append(tags, { html: true }) })
      // Plain text for crawlers; the SPA clears #seo on boot.
      .on("#seo", { element: (e) => void e.setInnerContent(`<h1>${esc(meta.title)}</h1><p>${esc(meta.description)}</p>`, { html: true }) })
      .transform(shell);

    const out = new Response(res.body, res);
    out.headers.set("cache-control", `public, max-age=${TTL_SECONDS}`);
    ctx.waitUntil(cache.put(cacheKey, out.clone()));
    return out;
  },
} satisfies ExportedHandler<Env>;
