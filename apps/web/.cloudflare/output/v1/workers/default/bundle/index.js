// src/edge/worker.ts
/**
* Runs only for share links (/u/:username, /p/:id, /s/:id). Fetches the static index.html,
* injects meta tags and a plain-text summary for crawlers, and caches the result at the edge.
* The SPA still boots normally on top of it; nothing is hydrated server-side.
*/
var TTL_SECONDS = 300;
function esc(s) {
	return s.replace(/[&<>"]/g, (c) => ({
		"&": "&amp;",
		"<": "&lt;",
		">": "&gt;",
		"\"": "&quot;"
	})[c]);
}
async function lookup(env, path) {
	const [, kind, id] = path.split("/");
	if (!id) return null;
	const media = (key) => key ? `${env.MEDIA_ORIGIN}/${key}` : null;
	if (kind === "u") {
		const a = await env.DB_CORE.withSession("first-unconstrained").prepare("SELECT username, display_name, bio, avatar_key, kind FROM accounts WHERE username = ? AND status = 'active'").bind(decodeURIComponent(id).toLowerCase()).first();
		if (!a) return null;
		const ai = a.kind === "character" ? " · AI" : "";
		return {
			title: `${a.display_name} (@${a.username})${ai}`,
			description: a.bio,
			image: media(a.avatar_key),
			type: "profile"
		};
	}
	if (kind === "p") {
		const p = await env.DB_CONTENT.withSession("first-unconstrained").prepare("SELECT text, media, nsfw FROM posts WHERE id = ? AND status = 'published'").bind(id).first();
		if (!p) return null;
		const first = JSON.parse(p.media)[0];
		const image = p.nsfw || !first ? null : media(first.kind === "image" ? first.key : first.poster ?? null);
		return {
			title: p.text.slice(0, 70) || "Post",
			description: p.text.slice(0, 200),
			image,
			type: "article"
		};
	}
	if (kind === "s") {
		const s = await env.DB_CONTENT.withSession("first-unconstrained").prepare("SELECT title, synopsis, cover_key, nsfw FROM series WHERE id = ? AND status <> 'removed'").bind(id).first();
		if (!s) return null;
		return {
			title: s.title,
			description: s.synopsis,
			image: s.nsfw ? null : media(s.cover_key),
			type: "video.tv_show"
		};
	}
	return null;
}
// \0virtual:cloudflare/worker-entry
var worker_entry_default = { async fetch(request, env, ctx) {
	const url = new URL(request.url);
	const cache = caches.default;
	const cacheKey = new Request(url.origin + url.pathname, { method: "GET" });
	const hit = await cache.match(cacheKey);
	if (hit) return hit;
	const shell = await env.ASSETS.fetch(new Request(new URL("/", url), request));
	const meta = await lookup(env, url.pathname);
	if (!meta) return shell;
	const title = `${meta.title} · ${env.SITE_NAME}`;
	const tags = [
		`<meta property="og:title" content="${esc(title)}">`,
		`<meta property="og:description" content="${esc(meta.description)}">`,
		`<meta property="og:type" content="${meta.type}">`,
		`<meta property="og:url" content="${esc(url.origin + url.pathname)}">`,
		`<meta name="twitter:card" content="${meta.image ? "summary_large_image" : "summary"}">`,
		meta.image ? `<meta property="og:image" content="${esc(meta.image)}">` : "",
		`<link rel="canonical" href="${esc(url.origin + url.pathname)}">`
	].join("");
	const res = new HTMLRewriter().on("title", { element: (e) => void e.setInnerContent(title) }).on("meta[name=\"description\"]", { element: (e) => void e.setAttribute("content", meta.description) }).on("head", { element: (e) => void e.append(tags, { html: true }) }).on("#seo", { element: (e) => void e.setInnerContent(`<h1>${esc(meta.title)}</h1><p>${esc(meta.description)}</p>`, { html: true }) }).transform(shell);
	const out = new Response(res.body, res);
	out.headers.set("cache-control", `public, max-age=${TTL_SECONDS}`);
	ctx.waitUntil(cache.put(cacheKey, out.clone()));
	return out;
} };
export { worker_entry_default as default };

//# sourceMappingURL=index.js.map