/**
 * Objects held after an AI block (/q/*), read from the private bucket after checking the short-lived token the API
 * signs for staff reviewing the block. Never cached: the object may be deleted or restored at any time.
 */
import { parseQuarantinePath, quarantineKey, verifyQuarantine } from "@app/core/playback";

export async function serveQuarantine(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET" } });
  const target = parseQuarantinePath(new URL(request.url).pathname);
  if (!target) return new Response(null, { status: 404 });
  if (!(await verifyQuarantine(env.PLAYBACK_SECRET, target.key, target.token))) return new Response(null, { status: 403 });
  const obj = await env.EPISODES.get(quarantineKey(target.key));
  if (!obj) return new Response(null, { status: 404 });
  return new Response(obj.body, {
    headers: {
      "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
