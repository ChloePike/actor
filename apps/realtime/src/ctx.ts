/**
 * Context for calling @app/domain from inside Durable Objects.
 * The ConfigCache lives at module scope and is shared by the isolate.
 */
import type { RealtimeEnv } from "./env.ts";
import { ConfigCache, ConfigStore, DbSessions, createLogger, queueJobBus, type MediaStore, manualStablecoinPayouts, unconfiguredPaymentProvider } from "@app/core";
import { d1ConfigSource } from "@app/domain/config";
import type { Ctx, RealtimePort } from "@app/domain/context";
import type { RateLimiter } from "@app/domain/moderation";
import type { UserHub } from "./user-hub.ts";

const configStore = new ConfigStore();

const noMedia: MediaStore = {
  presignPut: () => Promise.reject(new Error("not available in realtime")),
  publicUrl: (key) => key,
  episodePlaybackUrl: () => Promise.reject(new Error("not available in realtime")),
  episodePosterUrl: () => Promise.reject(new Error("not available in realtime")),
  quarantineUrl: () => Promise.reject(new Error("not available in realtime")),
};
/** Rate limits counted in each account's UserHub */
export function hubRateLimiter(hubs: DurableObjectNamespace<UserHub>): RateLimiter {
  return {
    hit: (accountId, action, limit, now) => hubs.getByName(accountId).rateHit(action, limit, now),
    restrict: (accountId, until) => hubs.getByName(accountId).setRestriction(until),
  };
}

export function domainCtx(env: RealtimeEnv, realtime: RealtimePort, viewer: Ctx["viewer"], rate?: RateLimiter): Ctx {
  const config = new ConfigCache(d1ConfigSource(env.DB_CORE.withSession("first-unconstrained")), configStore);
  return {
    db: new DbSessions({ core: env.DB_CORE, content: env.DB_CONTENT, commerce: env.DB_COMMERCE }, {}, true),
    jobs: queueJobBus(env.JOBS),
    config,
    realtime,
    media: noMedia,
    payments: unconfiguredPaymentProvider,
    stablecoins: manualStablecoinPayouts,
    log: createLogger({ worker: "realtime" }),
    rate,
    now: Date.now(),
    viewer,
  };
}
