import type { EdgeCache } from "./ports.ts";

/**
 * Cache-Control of objects in the public media bucket (uploads, generated media, transcoder output). Keys never change
 * content, but a takedown must not stay cached for long when a purge is missing or fails: this bounds both the edge
 * and the browser copy to an hour.
 */
export const MEDIA_CACHE_CONTROL = "public, max-age=3600";

/** URLs per purge call on every plan below Enterprise (Cloudflare "single-file purge limits") */
export const PURGE_MAX_URLS = 100;

export const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";

/** Purge by URL (`POST /zones/{zone_id}/purge_cache` with `files`), PURGE_MAX_URLS per call. */
export function cloudflarePurge(opts: { token: string; zoneId: string }, fetcher: typeof fetch = fetch): EdgeCache {
  return {
    async purge(urls) {
      for (let i = 0; i < urls.length; i += PURGE_MAX_URLS) {
        const res = await fetcher(`${CLOUDFLARE_API}/zones/${opts.zoneId}/purge_cache`, {
          method: "POST",
          headers: { authorization: `Bearer ${opts.token}`, "content-type": "application/json" },
          body: JSON.stringify({ files: urls.slice(i, i + PURGE_MAX_URLS) }),
        });
        const body = (await res.json().catch(() => null)) as { success?: boolean; errors?: Array<{ code: number; message: string }> } | null;
        if (!res.ok || !body?.success) throw new Error(`purge_cache ${res.status}: ${body?.errors?.map((e) => `${e.code} ${e.message}`).join("; ") ?? "no body"}`);
      }
    },
  };
}
