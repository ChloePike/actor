import { bindings, defineConfig, defineWorker, triggers } from "cf/config";
import { ANALYTICS, COMPAT_DATE, COMPAT_FLAGS, D1, QUEUES, R2, ROUTES, SAMPLING, VECTORIZE, WORKERS, ZONE } from "../../infra/resources.ts";
import { worker as realtime } from "../realtime/cloudflare.config.ts";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export const worker = defineWorker({
  name: WORKERS.api,
  compatibilityDate: COMPAT_DATE,
  compatibilityFlags: COMPAT_FLAGS,
  entrypoint,
  // Same-origin routes: /api, /oauth and /.well-known, so the SPA never triggers CORS preflights
  triggers: [
    triggers.fetch({ pattern: ROUTES.api, zone: ZONE }),
    triggers.fetch({ pattern: ROUTES.oauth, zone: ZONE }),
    triggers.fetch({ pattern: ROUTES.wellKnown, zone: ZONE }),
  ],
  // Per-request CPU cap: exceeding it means a bug, and failing is cheaper than an open-ended bill
  limits: { cpuMs: 50 },
  observability: {
    enabled: true,
    logs: { enabled: true, headSamplingRate: SAMPLING.logs, invocationLogs: false },
    traces: { enabled: true, headSamplingRate: SAMPLING.traces },
  },
  env: {
    DB_CORE: bindings.d1({ name: D1.core }),
    DB_CONTENT: bindings.d1({ name: D1.content }),
    DB_COMMERCE: bindings.d1({ name: D1.commerce }),
    MEDIA: bindings.r2({ name: R2.media }),
    JOBS: bindings.queue<import("@app/core").Job>({ name: QUEUES.jobs }),
    PUBLIC_CACHE: bindings.kv({ id: process.env.PUBLIC_CACHE_KV_ID }),
    // Recommendations: content vectors and the impression/interaction log
    VECTORS: bindings.vectorize({ name: VECTORIZE.content }),
    RECOMMEND_EVENTS: bindings.analyticsEngineDataset({ name: ANALYTICS.recommend }),
    USER_HUB: bindings.durableObject({ worker: realtime, exportName: "UserHub" }),
    COUNTERS: bindings.durableObject({ worker: realtime, exportName: "CounterShard" }),
    CONVERSATION: bindings.durableObject({ worker: realtime, exportName: "Conversation" }),
    RL_AUTH: bindings.rateLimit({ namespace: "1001", simple: { limit: 10, period: 60 } }),
    RL_WRITE: bindings.rateLimit({ namespace: "1002", simple: { limit: 60, period: 60 } }),
    PUBLIC_ORIGIN: bindings.text(`https://${process.env.APP_HOST ?? "app.example.com"}`),
    ADMIN_ORIGIN: bindings.text(`https://${process.env.ADMIN_HOST ?? `admin.${process.env.APP_HOST ?? "app.example.com"}`}`),
    MEDIA_BUCKET: bindings.text(R2.media),
    // Studio sources are uploaded here (presigned), never to the public media bucket
    EPISODES_BUCKET: bindings.text(R2.episodes),
    MEDIA_ORIGIN: bindings.text(process.env.MEDIA_ORIGIN ?? "https://media.example.com"),
    GOOGLE_CLIENT_ID: bindings.text(process.env.GOOGLE_CLIENT_ID ?? ""),
    TURNSTILE_SITE_KEY: bindings.text(process.env.TURNSTILE_SITE_KEY ?? ""),
    // Web Push: the browser subscribes with this key; the jobs Worker signs with the matching private key
    VAPID_PUBLIC_KEY: bindings.text(process.env.VAPID_PUBLIC_KEY ?? ""),
    // "sandbox" settles instantly (local dev only); unset disables payments
    PAYMENT_PROVIDER: bindings.text(process.env.PAYMENT_PROVIDER ?? "none"),
    // Copywriting help in the composer (POST /ai/copy) is the one model call on a request path; same routes as jobs
    AI: bindings.ai(),
    MODEL_CALLS: bindings.analyticsEngineDataset({ name: ANALYTICS.modelCalls }),
    // "scripted": canned model answers (local dev)
    MODEL_PROVIDER: bindings.text(process.env.MODEL_PROVIDER ?? "routes"),
    // Secrets: set with `cf workers secrets update`, never committed
    TOKEN_SECRET: bindings.secret(),
    GOOGLE_CLIENT_SECRET: bindings.secret(),
    TURNSTILE_SECRET: bindings.secret(),
    OIDC_PRIVATE_JWK: bindings.secret(),
    R2_ACCESS_KEY_ID: bindings.secret(),
    R2_SECRET_ACCESS_KEY: bindings.secret(),
    R2_ACCOUNT_ID: bindings.secret(),
    PAYMENT_API_KEY: bindings.secret(),
    PAYMENT_WEBHOOK_SECRET: bindings.secret(),
    PLAYBACK_SECRET: bindings.secret(),
    LLM_API_KEY: bindings.secret(),
    // Seals staff TOTP secrets and keys the recovery-code hashes; changing it voids every enrolled authenticator app
    STAFF_2FA_KEY: bindings.secret(),
  },
});

export default defineConfig({ worker });
