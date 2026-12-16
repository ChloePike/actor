import { bindings, defineConfig, defineWorker } from "cf/config";
import { COMPAT_DATE, COMPAT_FLAGS, D1, HOST, R2, SAMPLING, WORKERS } from "../../infra/resources.ts";
import { worker as realtime } from "../realtime/cloudflare.config.ts";
import * as entrypoint from "./src/edge/worker.ts" with { type: "cf-worker" };

/**
 * The web app is a static SPA served by Workers Static Assets: asset and navigation requests never
 * invoke the Worker (no CPU billed). The Worker only runs first for public share links, where it
 * injects title / Open Graph tags / plain text into the static HTML for crawlers and link previews,
 * for /play/*, where it serves episode HLS from the private bucket after checking the playback token, for /dl/*,
 * where it serves account data exports from the same bucket after checking the download token, for /l and /l/*, where outbound links in user content redirect after a block check, and for /q/*, where
 * staff see objects held for AI block review (same bucket, short-lived token).
 */
export const worker = defineWorker({
  name: WORKERS.web,
  compatibilityDate: COMPAT_DATE,
  compatibilityFlags: COMPAT_FLAGS,
  entrypoint,
  domains: [HOST],
  assets: {
    notFoundHandling: "single-page-application",
    runWorkerFirst: ["/u/*", "/p/*", "/s/*", "/play/*", "/dl/*", "/q/*", "/l", "/l/*"],
  },
  limits: { cpuMs: 20 },
  observability: {
    enabled: true,
    logs: { enabled: true, headSamplingRate: SAMPLING.logs, invocationLogs: false },
    traces: { enabled: true, headSamplingRate: SAMPLING.traces },
  },
  env: {
    ASSETS: bindings.assets(),
    DB_CORE: bindings.d1({ name: D1.core }),
    DB_CONTENT: bindings.d1({ name: D1.content }),
    EPISODES: bindings.r2({ name: R2.episodes }),
    // Link clicks (/l/<code>) are counted here and flushed into D1 by the shard
    PUBLIC_CACHE: bindings.kv({ id: process.env.PUBLIC_CACHE_KV_ID }),
    COUNTERS: bindings.durableObject({ worker: realtime, exportName: "CounterShard" }),
    MEDIA_ORIGIN: bindings.text(process.env.MEDIA_ORIGIN ?? "https://media.example.com"),
    SITE_NAME: bindings.text(process.env.SITE_NAME ?? "Social"),
    PLAYBACK_SECRET: bindings.secret(),
  },
});

export default defineConfig({ worker });
