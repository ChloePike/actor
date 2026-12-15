import type { Conversation } from "./conversation.ts";
import type { CounterShard } from "./counter-shard.ts";
import type { UserHub } from "./user-hub.ts";

/**
 * Loopback namespaces for this Worker's own Durable Objects.
 * `ctx.exports` is typed from the *current project's* generated types, which differ when another
 * Worker type-checks these files to get RPC types, so the shape is declared explicitly here.
 */
export interface RealtimeExports {
  UserHub: DurableObjectNamespace<UserHub>;
  Conversation: DurableObjectNamespace<Conversation>;
  CounterShard: DurableObjectNamespace<CounterShard>;
}

export function own(ctx: { exports: unknown }): RealtimeExports {
  return ctx.exports as RealtimeExports;
}
