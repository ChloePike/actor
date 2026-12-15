import { defineConfig, defineWorker, exports, triggers } from "cf/config";
import { COMPAT_DATE, COMPAT_FLAGS, ROUTES, SAMPLING, WORKERS, ZONE } from "../../infra/resources.ts";
import { realtimeBindings } from "./bindings.ts";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * Realtime Worker: WebSocket entry point plus three SQLite-backed Durable Object classes.
 * - UserHub, one per account: live connections (hibernating, so idle sockets cost nothing),
 *   notifications, home timeline cache, conversation list and unread counts. Hot state stays close to the user.
 * - Conversation, one per chat: messages by seq, paid-message charging, read receipts, delivery.
 * - CounterShard, 64 shards by post ID: merges like/view deltas and flushes them to D1 in batches.
 */
export const worker = defineWorker({
  name: WORKERS.realtime,
  compatibilityDate: COMPAT_DATE,
  compatibilityFlags: COMPAT_FLAGS,
  entrypoint,
  triggers: [triggers.fetch({ pattern: ROUTES.realtime, zone: ZONE })],
  limits: { cpuMs: 50 },
  observability: {
    enabled: true,
    logs: { enabled: true, headSamplingRate: SAMPLING.logs, invocationLogs: false },
    traces: { enabled: true, headSamplingRate: SAMPLING.traces },
  },
  exports: {
    UserHub: exports.durableObject({ storage: "sqlite" }),
    Conversation: exports.durableObject({ storage: "sqlite" }),
    CounterShard: exports.durableObject({ storage: "sqlite" }),
  },
  env: realtimeBindings,
});

export default defineConfig({ worker });
