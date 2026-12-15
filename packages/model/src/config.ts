import type { EmbedPurpose, Purpose } from "./provider.ts";
import type { Route } from "./router.ts";

// Admin config for the model layer (core.config, read through ConfigCache, so a change applies without a deploy).
// The keys and what they mean are listed in README.md.

const WORKERS_AI_TEXT = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

/** `ai.models`: per purpose, which backend ("openai" or "workers-ai") and which model id there. */
export const DEFAULT_ROUTES: Record<Purpose, Route> = {
  reply: { provider: "workers-ai", model: WORKERS_AI_TEXT },
  classify: { provider: "workers-ai", model: WORKERS_AI_TEXT },
  check: { provider: "workers-ai", model: WORKERS_AI_TEXT },
  owncheck: { provider: "workers-ai", model: WORKERS_AI_TEXT },
  locate: { provider: "workers-ai", model: WORKERS_AI_TEXT },
  memory: { provider: "workers-ai", model: WORKERS_AI_TEXT },
  night: { provider: "workers-ai", model: WORKERS_AI_TEXT },
  comment: { provider: "workers-ai", model: WORKERS_AI_TEXT },
  post: { provider: "workers-ai", model: WORKERS_AI_TEXT },
  moderation: { provider: "workers-ai", model: "@cf/meta/llama-guard-3-8b" },
  moderation_image: { provider: "workers-ai", model: "@cf/meta/llama-4-scout-17b-16e-instruct" },
};

/**
 * `ai.embed_models`: the embedding model per purpose. Its dimensions must match the Vectorize index (bge-m3: 1024,
 * multilingual); changing the model means a new index.
 */
export const DEFAULT_EMBED_ROUTES: Record<EmbedPurpose, Route> = {
  memory: { provider: "workers-ai", model: "@cf/baai/bge-m3" },
  recommend: { provider: "workers-ai", model: "@cf/baai/bge-m3" },
};

/** `ai.openai`: the OpenAI-compatible endpoint. Its key is the `LLM_API_KEY` secret; with no key the backend is off. */
export const DEFAULT_OPENAI = { baseUrl: "", retries: 1 };

/** `ai.timeout_ms`: a call's bound when its route names none. */
export const DEFAULT_TIMEOUT_MS = 30_000;

export const MODEL_CONFIG_DEFAULTS = {
  "ai.models": DEFAULT_ROUTES,
  "ai.embed_models": DEFAULT_EMBED_ROUTES,
  "ai.openai": DEFAULT_OPENAI,
  "ai.timeout_ms": DEFAULT_TIMEOUT_MS,
};

export interface ModelConfig {
  routes: Record<Purpose, Route>;
  embedRoutes: Record<EmbedPurpose, Route>;
  openai: typeof DEFAULT_OPENAI;
  timeoutMs: number;
}

/** The model config from admin config, each purpose falling back to its default when the stored value leaves it out. */
export async function readModelConfig(get: <T>(key: string, fallback: T) => Promise<T>): Promise<ModelConfig> {
  const [routes, embedRoutes, openai, timeoutMs] = await Promise.all([
    get<Partial<Record<Purpose, Route>>>("ai.models", DEFAULT_ROUTES),
    get<Partial<Record<EmbedPurpose, Route>>>("ai.embed_models", DEFAULT_EMBED_ROUTES),
    get<Partial<typeof DEFAULT_OPENAI>>("ai.openai", DEFAULT_OPENAI),
    get<number>("ai.timeout_ms", DEFAULT_TIMEOUT_MS),
  ]);
  return {
    routes: { ...DEFAULT_ROUTES, ...routes },
    embedRoutes: { ...DEFAULT_EMBED_ROUTES, ...embedRoutes },
    openai: { ...DEFAULT_OPENAI, ...openai },
    timeoutMs,
  };
}
