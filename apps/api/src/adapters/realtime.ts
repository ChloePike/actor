import type { RealtimePort } from "@app/domain/context";
import type { RateLimiter } from "@app/domain/moderation";
import type { RecommendStore } from "@app/domain/recommend";

import { AppError, counterShardOf } from "@app/core";

/** RealtimePort backed by the realtime Worker's Durable Objects. */
export function realtimePort(env: Env): RealtimePort {
  return {
    async toAccount(accountId, event) {
      const hub = env.USER_HUB.getByName(accountId);
      if (event.kind === "notification") await hub.notify({ id: event.id, kind: event.type, actorId: event.actorId, subjectId: event.subjectId, createdAt: event.createdAt });
      else if (event.kind === "config_changed") await hub.configChanged(event.version);
    },
    async bumpCounter(postId, field, delta) {
      await env.COUNTERS.getByName(counterShardOf(postId)).bump(postId, field, delta);
    },
    watching: {
      record: (accountId, seriesId, episode, at) => env.USER_HUB.getByName(accountId).watchRecord(seriesId, episode, at),
      recent: (accountId, limit) => env.USER_HUB.getByName(accountId).watchRecent(limit),
      last: (accountId, seriesId) => env.USER_HUB.getByName(accountId).watchLast(seriesId),
    },
    pendingPosts: {
      async put(accountId, entry) {
        if (!(await env.USER_HUB.getByName(accountId).pendingPut(entry))) throw new AppError("rate_limited");
      },
      list: (accountId) => env.USER_HUB.getByName(accountId).pendingList(),
      settle: (accountId, postId, error) => env.USER_HUB.getByName(accountId).pendingSettle(postId, error),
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
