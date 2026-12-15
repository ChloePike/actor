import { ConfigCache, DbSessions, createLogger, posterPath, queueJobBus, type MediaStore, type PaymentProvider } from "@app/core";
import { d1ConfigSource } from "@app/domain/config";
import type { Ctx, RealtimePort } from "@app/domain/context";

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

const noPayments: PaymentProvider = {
  id: "local",
  createCheckout: () => Promise.reject(new Error("not available in jobs")),
  parseWebhook: () => Promise.reject(new Error("not available in jobs")),
  payout: () => Promise.reject(new Error("payment provider not configured")),
};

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

/** Jobs run off the request path, so they always read from the primary. */
export function jobCtx(env: Env): Ctx {
  config ??= new ConfigCache(d1ConfigSource(env.DB_CORE));
  return {
    db: new DbSessions({ core: env.DB_CORE, content: env.DB_CONTENT, commerce: env.DB_COMMERCE }, {}, true),
    jobs: queueJobBus(env.JOBS),
    config,
    realtime: realtimePort(env),
    media: mediaStore(env),
    payments: noPayments,
    log,
    now: Date.now(),
    viewer: null,
  };
}
