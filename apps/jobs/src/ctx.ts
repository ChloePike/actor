import { ConfigCache, DbSessions, analyticsEventLog, createLogger, paymentProvider, posterPath, queueJobBus, vectorizeIndex, type MediaStore } from "@app/core";
import { d1ConfigSource } from "@app/domain/config";
import type { Ctx, RealtimePort } from "@app/domain/context";
import type { RecommendStore } from "@app/domain/recommend/state";
import { createModel, readModelConfig, type ModelProvider, type WorkersAiRunner } from "@app/model";

let config: ConfigCache | null = null;
const log = createLogger({ worker: "jobs" });

export function mediaStore(env: Env): MediaStore {
  return {
    presignPut: () => Promise.reject(new Error("uploads are not issued from jobs")),
    publicUrl: (key) => `${env.MEDIA_ORIGIN}/${key}`,
    episodePlaybackUrl: () => Promise.reject(new Error("playback URLs are not issued from jobs")),
    episodePosterUrl: posterPath,
  };
}

export function realtimePort(env: Env): RealtimePort {
  return {
    async toAccount(accountId, event) {
      if (event.kind === "notification") await env.USER_HUB.getByName(accountId).notify({ id: event.id, kind: event.type, actorId: event.actorId, subjectId: event.subjectId, createdAt: event.createdAt });
      else if (event.kind === "config_changed") await env.USER_HUB.getByName(accountId).configChanged(event.version);
    },
    async bumpCounter() {
      // Jobs never bump counters directly.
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

/** Embeddings through the model layer; routes are read from admin config on each call, so a change needs no deploy. */
function embedder(env: Env, cfg: ConfigCache): Pick<ModelProvider, "embed"> {
  return {
    async embed(texts, purpose) {
      const model = createModel(await readModelConfig((k, fb) => cfg.get(k, fb)), { ai: env.AI as unknown as WorkersAiRunner });
      return model.embed!(texts, purpose);
    },
  };
}

/** Jobs run off the request path, so they always read from the primary. */
export function jobCtx(env: Env): Ctx {
  config ??= new ConfigCache(d1ConfigSource(env.DB_CORE));
  return {
    db: new DbSessions({ core: env.DB_CORE, content: env.DB_CONTENT, commerce: env.DB_COMMERCE }, {}, true),
    jobs: queueJobBus(env.JOBS),
    config,
    realtime: realtimePort(env),
    media: mediaStore(env),
    payments: paymentProvider({ provider: env.PAYMENT_PROVIDER, webhookSecret: env.PAYMENT_WEBHOOK_SECRET, apiKey: env.PAYMENT_API_KEY, publicOrigin: "" }),
    log,
    recommend: { vectors: vectorizeIndex(env.VECTORS), store: hubRecommendStore(env), events: analyticsEventLog(env.RECOMMEND_EVENTS), model: embedder(env, config) },
    now: Date.now(),
    viewer: null,
  };
}
