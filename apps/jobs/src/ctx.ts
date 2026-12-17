import { originHosts } from "@app/contracts";
import { ConfigCache, ConfigStore, DbSessions, counterShardOf, analyticsEventLog, kvPublicCache, createLogger, manualStablecoinPayouts, paymentProvider, queueJobBus, vectorizeIndex, type MediaStore } from "@app/core";
import { d1ConfigSource } from "@app/domain/config";
import type { Ctx, RealtimePort } from "@app/domain/context";
import type { RateLimiter } from "@app/domain/moderation";
import type { RecommendStore } from "@app/domain/recommend/state";
import type { ModelProvider } from "@app/model";
import { modelFor } from "./adapters/ai.ts";

const configStore = new ConfigStore();
const log = createLogger({ worker: "jobs" });

export function mediaStore(env: Env): MediaStore {
  return {
    presignPut: () => Promise.reject(new Error("uploads are not issued from jobs")),
    publicUrl: (key) => `${env.MEDIA_ORIGIN}/${key}`,
    episodePlaybackUrl: () => Promise.reject(new Error("playback URLs are not issued from jobs")),
    episodePosterUrl: () => Promise.reject(new Error("poster URLs are not issued from jobs")),
    quarantineUrl: () => Promise.reject(new Error("quarantine links are not issued from jobs")),
  };
}

export function realtimePort(env: Env): RealtimePort {
  return {
    async toAccount(accountId, event) {
      if (event.kind === "notification") await env.USER_HUB.getByName(accountId).notify({ id: event.id, kind: event.type, actorId: event.actorId, subjectId: event.subjectId, createdAt: event.createdAt });
      else if (event.kind === "config_changed") await env.USER_HUB.getByName(accountId).configChanged(event.version);
    },
    async bumpCounter(postId, field, delta) {
      await env.COUNTERS.getByName(counterShardOf(postId)).bump(postId, field, delta);
    },
    pendingPosts: {
      put: () => Promise.reject(new Error("pending posts are put by the API")),
      list: () => Promise.reject(new Error("pending posts are listed by the API")),
      settle: (accountId, postId, error) => env.USER_HUB.getByName(accountId).pendingSettle(postId, error),
    },
  };
}

/** The recommendation state in each account's UserHub */
export function hubRecommendStore(env: Env): RecommendStore {
  return {
    read: (accountId, feed, req) => env.USER_HUB.getByName(accountId).recommendRead(feed, req),
    write: (accountId, feed, list) => env.USER_HUB.getByName(accountId).recommendWrite(feed, list),
    signal: (accountId, input) => env.USER_HUB.getByName(accountId).recommendSignal(input),
  };
}

/** Penalties set from jobs (automatic spam rate limits) are mirrored into the account's UserHub */
function hubRateLimiter(env: Env): RateLimiter {
  return {
    hit: (accountId, action, limit, now) => env.USER_HUB.getByName(accountId).rateHit(action, limit, now),
    restrict: (accountId, until) => env.USER_HUB.getByName(accountId).setRestriction(until),
  };
}

/** Embeddings through the jobs Worker's one model provider (routes from admin config, so no deploy to change). */
function embedder(env: Env, cfg: ConfigCache): Pick<ModelProvider, "embed"> {
  return {
    async embed(texts, purpose) {
      return (await modelFor(env, cfg)).embed!(texts, purpose);
    },
  };
}

/** Jobs run off the request path, so they always read from the primary. */
export function jobCtx(env: Env): Ctx {
  const config = new ConfigCache(d1ConfigSource(env.DB_CORE), configStore);
  return {
    db: new DbSessions({ core: env.DB_CORE, content: env.DB_CONTENT, commerce: env.DB_COMMERCE }, {}, true),
    jobs: queueJobBus(env.JOBS),
    config,
    realtime: realtimePort(env),
    media: mediaStore(env),
    payments: paymentProvider({ provider: env.PAYMENT_PROVIDER, webhookSecret: env.PAYMENT_WEBHOOK_SECRET, apiKey: env.PAYMENT_API_KEY, publicOrigin: "" }),
    stablecoins: manualStablecoinPayouts,
    log,
    recommend: { vectors: vectorizeIndex(env.VECTORS), store: hubRecommendStore(env), events: analyticsEventLog(env.RECOMMEND_EVENTS), model: embedder(env, config) },
    rate: hubRateLimiter(env),
    ownHosts: originHosts([env.PUBLIC_ORIGIN, env.MEDIA_ORIGIN]),
    publicCache: env.PUBLIC_CACHE ? kvPublicCache(env.PUBLIC_CACHE) : undefined,
    now: Date.now(),
    viewer: null,
  };
}
