/**
 * Context for calling @app/domain from inside Durable Objects.
 * The ConfigCache lives at module scope and is shared by the isolate.
 */
import type { RealtimeEnv } from "./env.ts";
import { ConfigCache, DbSessions, createLogger, posterPath, queueJobBus, type MediaStore, type PaymentProvider } from "@app/core";
import { d1ConfigSource } from "@app/domain/config";
import type { Ctx, RealtimePort } from "@app/domain/context";

let config: ConfigCache | null = null;

const noMedia: MediaStore = {
  presignPut: () => Promise.reject(new Error("not available in realtime")),
  publicUrl: (key) => key,
  episodePlaybackUrl: () => Promise.reject(new Error("not available in realtime")),
  episodePosterUrl: posterPath,
};
const noPayments: PaymentProvider = {
  id: "none",
  createCheckout: () => Promise.reject(new Error("not available in realtime")),
  parseWebhook: () => Promise.reject(new Error("not available in realtime")),
  payout: () => Promise.reject(new Error("not available in realtime")),
};

export function domainCtx(env: RealtimeEnv, realtime: RealtimePort, viewer: Ctx["viewer"]): Ctx {
  config ??= new ConfigCache(d1ConfigSource(env.DB_CORE.withSession("first-unconstrained")));
  return {
    db: new DbSessions({ core: env.DB_CORE, content: env.DB_CONTENT, commerce: env.DB_COMMERCE }, {}, true),
    jobs: queueJobBus(env.JOBS),
    config,
    realtime,
    media: noMedia,
    payments: noPayments,
    log: createLogger({ worker: "realtime" }),
    now: Date.now(),
    viewer,
  };
}
