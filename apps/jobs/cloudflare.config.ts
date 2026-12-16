import { bindings, defineConfig, defineContainer, defineWorker, exports, triggers } from "cf/config";
import { ANALYTICS, COMPAT_DATE, COMPAT_FLAGS, D1, HOST, QUEUES, R2, SAMPLING, VECTORIZE, WORKERS } from "../../infra/resources.ts";
import { worker as realtime } from "../realtime/cloudflare.config.ts";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/** ffmpeg in a container, started on demand by the Transcoder Durable Object and stopped when idle. */
const transcoder = defineContainer({
  name: "sp-transcoder",
  schedulingPolicy: "durable-object",
  images: { ffmpeg: { dockerfile: "./container/Dockerfile", buildContext: "./container" } },
});

/**
 * NO_CONTAINERS=1 builds the Worker without the transcoder image, which needs Docker: CI checks that the Worker builds.
 * Never set for a deploy (the Transcoder would have no container).
 */
const noContainers = process.env.NO_CONTAINERS === "1";

/**
 * Background Worker: queue consumer (batches of up to 100) plus cron triggers.
 * Nothing here is on a user's request path.
 */
export const worker = defineWorker({
  name: WORKERS.jobs,
  compatibilityDate: COMPAT_DATE,
  compatibilityFlags: COMPAT_FLAGS,
  entrypoint,
  triggers: [
    triggers.queue({ name: QUEUES.jobs, maxBatchSize: 100, maxBatchTimeout: 2, maxRetries: 5 /* JOB_MAX_RETRIES in @app/core; dev cannot load a file the config and the Worker share */, deadLetterQueue: QUEUES.jobsDlq }),
    // Every minute: scheduled posts, episode releases. Every 10 minutes: trending scores, expiry sweeps.
    triggers.scheduled({ schedule: "* * * * *" }),
    triggers.scheduled({ schedule: "*/10 * * * *" }),
  ],
  observability: {
    enabled: true,
    logs: { enabled: true, headSamplingRate: SAMPLING.logs, invocationLogs: false },
    traces: { enabled: true, headSamplingRate: SAMPLING.traces },
  },
  exports: {
    Transcoder: exports.durableObject({ storage: "sqlite", ...(noContainers ? {} : { container: transcoder }) }),
  },
  env: {
    DB_CORE: bindings.d1({ name: D1.core }),
    DB_CONTENT: bindings.d1({ name: D1.content }),
    DB_COMMERCE: bindings.d1({ name: D1.commerce }),
    MEDIA: bindings.r2({ name: R2.media }),
    MEDIA_BUCKET: bindings.text(R2.media),
    EPISODES_BUCKET: bindings.text(R2.episodes),
    // Private bucket: poster moderation reads it; account data exports are written here, never to the public media bucket
    EPISODES: bindings.r2({ name: R2.episodes }),
    MEDIA_ORIGIN: bindings.text(process.env.MEDIA_ORIGIN ?? "https://media.example.com"),
    // Site origin: the web Worker caches episode objects (Cache API) under it, so purges name it
    PUBLIC_ORIGIN: bindings.text(`https://${HOST}`),
    // Edge cache purge by URL after a takedown, quarantine or deletion: the zone of the site and MEDIA_ORIGIN hosts,
    // and an API token with Zone > Cache Purge on it. Without both nothing is purged (local dev).
    CF_ZONE_ID: bindings.text(process.env.CF_ZONE_ID ?? ""),
    CF_PURGE_TOKEN: bindings.secret(),
    JOBS: bindings.queue<import("@app/core").Job>({ name: QUEUES.jobs }),
    PUBLIC_CACHE: bindings.kv({ id: process.env.PUBLIC_CACHE_KV_ID }),
    // Recommendations: content vectors and the impression/interaction log
    VECTORS: bindings.vectorize({ name: VECTORIZE.content }),
    RECOMMEND_EVENTS: bindings.analyticsEngineDataset({ name: ANALYTICS.recommend }),
    USER_HUB: bindings.durableObject({ worker: realtime, exportName: "UserHub" }),
    CONVERSATION: bindings.durableObject({ worker: realtime, exportName: "Conversation" }),
    // Live post counters (likes Characters give in proactive rounds)
    COUNTERS: bindings.durableObject({ worker: realtime, exportName: "CounterShard" }),
    AI: bindings.ai(),
    // Character memory recall by meaning (packages/harness); without it recall goes by shared words
    MEMORY_VECTORS: bindings.vectorize({ name: VECTORIZE.memory }),
    // One row per model call (packages/model onCall)
    MODEL_CALLS: bindings.analyticsEngineDataset({ name: ANALYTICS.modelCalls }),
    // Image metadata and the downscaled copy sent to the image classifier
    IMAGES: bindings.images(),
    EMAIL: bindings.sendEmail(),
    MAIL_FROM: bindings.text(process.env.MAIL_FROM ?? "no-reply@example.com"),
    // "sandbox" settles instantly (local dev only); unset disables payments
    PAYMENT_PROVIDER: bindings.text(process.env.PAYMENT_PROVIDER ?? "none"),
    // "scripted" answers every model call with canned text (local dev, where Workers AI is unavailable); otherwise the
    // per-purpose routes of admin config apply
    MODEL_PROVIDER: bindings.text(process.env.MODEL_PROVIDER ?? "routes"),
    R2_ACCESS_KEY_ID: bindings.secret(),
    R2_SECRET_ACCESS_KEY: bindings.secret(),
    R2_ACCOUNT_ID: bindings.secret(),
    PAYMENT_API_KEY: bindings.secret(),
    PAYMENT_WEBHOOK_SECRET: bindings.secret(),
    // Key of the OpenAI-compatible model endpoint (admin config ai.openai); unset leaves only Workers AI
    LLM_API_KEY: bindings.secret(),
    // Web Push (VAPID): public key as in the api Worker, a contact for push services, and the private key (secret).
    // Without the private key no pushes are sent.
    VAPID_PUBLIC_KEY: bindings.text(process.env.VAPID_PUBLIC_KEY ?? ""),
    VAPID_SUBJECT: bindings.text(process.env.VAPID_SUBJECT ?? "mailto:ops@example.com"),
    VAPID_PRIVATE_KEY: bindings.secret(),
  },
});

export default defineConfig({ worker, containers: noContainers ? [] : [transcoder] });
