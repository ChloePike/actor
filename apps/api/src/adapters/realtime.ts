import type { RealtimePort } from "@app/domain/context";
import type { RateLimiter } from "@app/domain/moderation";
import type { RecommendStore } from "@app/domain/recommend";

const SHARDS = 64;
export function shardOf(postId: string): string {
  let h = 0;
  for (let i = 0; i < postId.length; i++) h = (h * 31 + postId.charCodeAt(i)) | 0;
  return `shard-${Math.abs(h) % SHARDS}`;
}

/** RealtimePort backed by the realtime Worker's Durable Objects. */
export function realtimePort(env: Env): RealtimePort {
  return {
    async toAccount(accountId, event) {
      const hub = env.USER_HUB.getByName(accountId);
      if (event.kind === "notification") await hub.notify({ id: event.id, kind: event.type, actorId: event.actorId, subjectId: event.subjectId, createdAt: event.createdAt });
      else if (event.kind === "config_changed") await hub.configChanged(event.version);
    },
    async bumpCounter(postId, field, delta) {
      await env.COUNTERS.getByName(shardOf(postId)).bump(postId, field, delta);
    },
  };
}

/** The recommendation state in each account's UserHub: one RPC per page, two when a list is ranked. */
export function hubRecommendStore(env: Env): RecommendStore {
  return {
    read: (accountId, feed, req) => env.USER_HUB.getByName(accountId).recommendRead(feed, req),
    write: (accountId, feed, list) => env.USER_HUB.getByName(accountId).recommendWrite(feed, list),
    signal: (accountId, input) => env.USER_HUB.getByName(accountId).recommendSignal(input),
  };
}

/** Action rate limits, counted in each account's UserHub */
export function hubRateLimiter(env: Env): RateLimiter {
  return {
    hit: (accountId, action, limit, now) => env.USER_HUB.getByName(accountId).rateHit(action, limit, now),
    restrict: (accountId, until) => env.USER_HUB.getByName(accountId).setRestriction(until),
  };
}
