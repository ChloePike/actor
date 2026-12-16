/**
 * Resource names and routes shared by every Worker. Change them here once.
 * Names only, no account IDs: cf resolves resources by name at deploy time (and creates missing ones).
 * Read replication is enabled when databases are created; see scripts/provision.sh.
 */
export const COMPAT_DATE = "2026-12-15";
export const COMPAT_FLAGS = ["nodejs_compat"];

/** Site hostname. Set APP_HOST (and APP_ZONE) before deploying. */
export const HOST = process.env.APP_HOST ?? "app.example.com";
export const ZONE = process.env.APP_ZONE ?? "example.com";

export const WORKERS = {
  web: "sp-web",
  admin: "sp-admin",
  api: "sp-api",
  realtime: "sp-realtime",
  jobs: "sp-jobs",
} as const;

/**
 * D1 is split by domain: each database has its own limits and replicas, so one hot area cannot starve another.
 * core: accounts, identities, social graph, config, OIDC
 * content: posts, stories, drama, engagement, search
 * commerce: subscriptions, points ledger, tips, unlocks, wallet, payouts
 */
export const D1 = {
  core: "sp-core",
  content: "sp-content",
  commerce: "sp-commerce",
} as const;

export const R2 = {
  media: "sp-media",
  /**
   * Private: transcoded episodes (e/), studio sources (src/) and account data exports (exports/). No custom domain
   * and no r2.dev URL: only the web Worker reads it, behind playback or download tokens.
   */
  episodes: "sp-episodes",
} as const;

/**
 * Vector indexes, 1024 dimensions (bge-m3), cosine; created by scripts/provision.sh with their metadata indexes.
 * memory: Character memory, metadata indexes on `user` and `scope`.
 * content: recommendation vectors of posts and series (see packages/domain/src/recommend/README.md).
 */
export const VECTORIZE = {
  memory: "sp-memory",
  content: "sp-content-vectors",
} as const;

/** Analytics Engine datasets (created on first write): model calls, and feed impressions and interactions. */
export const ANALYTICS = {
  modelCalls: "sp_model_calls",
  recommend: "sp_recommend",
} as const;

/**
 * One KV namespace for the public snapshots (signed-out lists, post pages, profiles; domain/publiccache). Its id is
 * printed by scripts/provision.sh and passed as PUBLIC_CACHE_KV_ID.
 */
export const KV = { publicCache: "sp-public-cache" } as const;

export const QUEUES = {
  jobs: "sp-jobs",
  jobsDlq: "sp-jobs-dlq",
} as const;

/** Same-origin routes: API and realtime live under the site host, so browsers never send CORS preflights (each preflight is a billed invocation). */
export const ROUTES = {
  api: `${HOST}/api/*`,
  oauth: `${HOST}/oauth/*`,
  wellKnown: `${HOST}/.well-known/*`,
  realtime: `${HOST}/rt/*`,
} as const;

/** Production sampling rates for logs and traces, to keep observability costs bounded. */
export const SAMPLING = { logs: 0.1, traces: 0.01 } as const;
