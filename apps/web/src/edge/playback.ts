/**
 * Episode media (/play/*). Why this design: R2 presigned URLs sign one object each, so an HLS playlist would
 * need rewriting on every request to sign its variant playlists and segments; WAF token authentication has the
 * same per-URL limitation and depends on the zone plan. Here the API issues one short-lived HMAC token per
 * episode, carried in the path so relative playlist URIs inherit it. Verifying it is one HMAC, the objects come
 * from a private bucket that has no public URL, and the edge cache is keyed by object key, not by token, so
 * R2 is read once per colo no matter how many viewers hold tokens. Same origin as the SPA, so hls.js needs no CORS.
 */
import { episodeCachePath, parsePlaybackPath, verifyPlayback, verifyPoster } from "@app/core/playback";

const CONTENT_TYPES: Record<string, string> = { m3u8: "application/vnd.apple.mpegurl", ts: "video/mp2t", jpg: "image/jpeg" };

export async function servePlayback(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  const url = new URL(request.url);
  const target = parsePlaybackPath(url.pathname);
  if (!target) return new Response(null, { status: 404 });
  const verify = target.poster ? verifyPoster : verifyPlayback;
  if (!(await verify(env.PLAYBACK_SECRET, target.episodeId, target.token))) return new Response(null, { status: 403 });

  // Token-gated responses must not be stored by shared caches under the token URL; the browser may keep them.
  const clientCache = "private, max-age=3600";
  const cacheKey = new Request(url.origin + episodeCachePath(target.key));
  const hit = await caches.default.match(cacheKey);
  if (hit) return withCacheControl(hit, clientCache, request.method);

  const obj = await env.EPISODES.get(target.key);
  if (!obj) return new Response(null, { status: 404 });
  const ext = target.key.slice(target.key.lastIndexOf(".") + 1);
  // Playlists and segments never change and are deleted only with an episode nobody could watch. A poster is
  // quarantined by an AI block: the jobs Worker purges this entry then, and the hour bounds it if that purge failed.
  const edgeCache = target.poster ? "public, max-age=3600" : "public, max-age=31536000, immutable";
  const headers = new Headers({ "content-type": CONTENT_TYPES[ext] ?? "application/octet-stream", etag: obj.httpEtag, "cache-control": edgeCache });
  const stored = new Response(obj.body, { headers });
  ctx.waitUntil(caches.default.put(cacheKey, stored.clone()));
  return withCacheControl(stored, clientCache, request.method);
}

function withCacheControl(res: Response, cacheControl: string, method: string): Response {
  const out = new Response(method === "HEAD" ? null : res.body, res);
  out.headers.set("cache-control", cacheControl);
  return out;
}
