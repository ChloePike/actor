import type { InferEnv } from "cf/config";
import type { realtimeBindings } from "../bindings.ts";

/**
 * This Worker's bindings, derived from its own binding declarations. Used instead of the global `Env`
 * because other Workers type-check these files (for Durable Object RPC types) with their own `Env`.
 */
export type RealtimeEnv = InferEnv<{ env: typeof realtimeBindings }>;
