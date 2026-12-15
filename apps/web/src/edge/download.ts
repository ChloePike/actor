/**
 * Account data exports (/dl/*), read from the private bucket after checking the short-lived token the API issued
 * to the account (GET /me/exports/:id/url). Never cached at the edge: an export is personal and fetched once.
 */
import { parseExportPath, verifyExport } from "@app/core/playback";

export async function serveExport(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET" } });
  const target = parseExportPath(new URL(request.url).pathname);
  if (!target) return new Response(null, { status: 404 });
  if (!(await verifyExport(env.PLAYBACK_SECRET, target.key, target.token))) return new Response(null, { status: 403 });
  const obj = await env.EPISODES.get(target.key);
  if (!obj) return new Response(null, { status: 404 });
  return new Response(obj.body, {
    headers: {
      "content-type": "application/json",
      "content-disposition": `attachment; filename="export-${target.key.slice(target.key.lastIndexOf("/") + 1)}"`,
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
    },
  });
}
