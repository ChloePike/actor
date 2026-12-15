import { cloudflarePurge, createLogger, episodeCachePath, PURGE_MAX_URLS, type EdgeCache, type JobBus } from "@app/core";

const log = createLogger({ worker: "jobs", adapter: "edge-cache" });
let warned = false;

/** Purge through the Cloudflare API, or null without CF_PURGE_TOKEN and CF_ZONE_ID (local dev): logged once, then skipped. */
export function edgeCache(env: Env): EdgeCache | null {
  if (env.CF_PURGE_TOKEN && env.CF_ZONE_ID) return cloudflarePurge({ token: env.CF_PURGE_TOKEN, zoneId: env.CF_ZONE_ID });
  if (!warned) {
    warned = true;
    log.warn("edge cache purge is off: CF_PURGE_TOKEN or CF_ZONE_ID is not set");
  }
  return null;
}

/**
 * Queues cache.purge jobs for objects that just left their URL, PURGE_MAX_URLS per job so each job is one API call
 * that the queue retries on its own. One message per job: a batch of many would exceed the queue's batch size.
 */
export async function purgeLater(env: Env, jobs: JobBus, objects: { media?: string[]; episodes?: string[] }): Promise<void> {
  if (!edgeCache(env)) return;
  const all = [...(objects.media ?? []).map((k) => ["m", k] as const), ...(objects.episodes ?? []).map((k) => ["e", k] as const)];
  for (let i = 0; i < all.length; i += PURGE_MAX_URLS) {
    const page = all.slice(i, i + PURGE_MAX_URLS);
    await jobs.dispatch({ type: "cache.purge", media: page.filter(([b]) => b === "m").map(([, k]) => k), episodes: page.filter(([b]) => b === "e").map(([, k]) => k) });
  }
}

export async function purge(env: Env, job: { media: string[]; episodes: string[] }): Promise<void> {
  await edgeCache(env)?.purge([...job.media.map((k) => `${env.MEDIA_ORIGIN}/${k}`), ...job.episodes.map((k) => env.PUBLIC_ORIGIN + episodeCachePath(k))]);
}
