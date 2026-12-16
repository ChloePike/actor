import type { MediaPurpose } from "./media.ts";
import type { EmbedPurpose, Purpose } from "./provider.ts";
import type { Route } from "./router.ts";

// Admin config for the model layer (core.config, read through ConfigCache, so a change applies without a deploy).
// The keys and what they mean are listed in README.md.

// Text, review and moderation calls go to Hyperouter (OpenAI-compatible); this model also reads images.
const TEXT: Route = { provider: "openai", model: "deepseek/deepseek-v4.1-flash-us" };

/** `ai.models`: per purpose, which backend ("openai" or "workers-ai") and which model id there. */
export const DEFAULT_ROUTES: Record<Purpose, Route> = {
  reply: TEXT,
  // Explicit turns: a model that writes NSFW without refusing
  reply_nsfw: { provider: "openai", model: "deepseek/deepseek-v4.1-flash-cyber" },
  classify: TEXT,
  check: TEXT,
  owncheck: TEXT,
  locate: TEXT,
  memory: TEXT,
  night: TEXT,
  comment: TEXT,
  post: TEXT,
  moderation: TEXT,
  moderation_image: TEXT,
  // The same vision-capable Hyperouter model as the image check: reading text off a picture is the cheap case of it
  image_text: TEXT,
  copy: TEXT,
};

/**
 * `ai.embed_models`: the embedding model per purpose. Its dimensions must match the Vectorize index (bge-m3: 1024,
 * multilingual); changing the model means a new index.
 */
export const DEFAULT_EMBED_ROUTES: Record<EmbedPurpose, Route> = {
  memory: { provider: "workers-ai", model: "@cf/baai/bge-m3" },
  recommend: { provider: "workers-ai", model: "@cf/baai/bge-m3" },
};

/** `ai.media_models`: generated images and video per purpose, on Hyperouter. */
export const DEFAULT_MEDIA_ROUTES: Record<MediaPurpose, Route> = {
  image: { provider: "hyperouter", model: "bytedance/seedream-5.5" },
  image_ref: { provider: "hyperouter", model: "bytedance/seedream-5.5" },
  // `seconds`: the model's allowed length; requests are clamped to it (alibaba/wan3.0 allows up to 30)
  video: { provider: "hyperouter", model: "bytedance/seedance-2.0-fast", seconds: [4, 15] },
};

/**
 * `ai.hyperouter`: the media endpoint, keyed by the `LLM_API_KEY` secret; with no key images and video are off.
 * `moderation`, when set, is sent as is with every image and video request (Hyperouter takes a string there and
 * answers 400 to anything else); unset, the field is left out.
 */
export const DEFAULT_HYPEROUTER: { baseUrl: string; moderation?: string } = { baseUrl: "https://api.hyperouter.app/v1" };

/** `ai.openai`: the OpenAI-compatible endpoint (Hyperouter). Its key is the `LLM_API_KEY` secret; with no key the backend is off. */
export const DEFAULT_OPENAI = { baseUrl: "https://api.hyperouter.app/v1", retries: 1 };

/** `ai.timeout_ms`: a call's bound when its route names none. */
export const DEFAULT_TIMEOUT_MS = 30_000;

export const MODEL_CONFIG_DEFAULTS = {
  "ai.models": DEFAULT_ROUTES,
  "ai.embed_models": DEFAULT_EMBED_ROUTES,
  "ai.openai": DEFAULT_OPENAI,
  "ai.timeout_ms": DEFAULT_TIMEOUT_MS,
  "ai.media_models": DEFAULT_MEDIA_ROUTES,
  "ai.hyperouter": DEFAULT_HYPEROUTER,
};

export interface ModelConfig {
  routes: Record<Purpose, Route>;
  embedRoutes: Record<EmbedPurpose, Route>;
  openai: typeof DEFAULT_OPENAI;
  timeoutMs: number;
  mediaRoutes: Record<MediaPurpose, Route>;
  hyperouter: typeof DEFAULT_HYPEROUTER;
}

/** The model config from admin config, each purpose falling back to its default when the stored value leaves it out. */
export async function readModelConfig(get: <T>(key: string, fallback: T) => Promise<T>): Promise<ModelConfig> {
  const [routes, embedRoutes, openai, timeoutMs, mediaRoutes, hyperouter] = await Promise.all([
    get<Partial<Record<Purpose, Route>>>("ai.models", DEFAULT_ROUTES),
    get<Partial<Record<EmbedPurpose, Route>>>("ai.embed_models", DEFAULT_EMBED_ROUTES),
    get<Partial<typeof DEFAULT_OPENAI>>("ai.openai", DEFAULT_OPENAI),
    get<number>("ai.timeout_ms", DEFAULT_TIMEOUT_MS),
    get<Partial<Record<MediaPurpose, Route>>>("ai.media_models", DEFAULT_MEDIA_ROUTES),
    get<Partial<typeof DEFAULT_HYPEROUTER>>("ai.hyperouter", DEFAULT_HYPEROUTER),
  ]);
  return {
    routes: { ...DEFAULT_ROUTES, ...routes },
    embedRoutes: { ...DEFAULT_EMBED_ROUTES, ...embedRoutes },
    openai: { ...DEFAULT_OPENAI, ...openai },
    timeoutMs,
    mediaRoutes: { ...DEFAULT_MEDIA_ROUTES, ...mediaRoutes },
    hyperouter: { ...DEFAULT_HYPEROUTER, ...hyperouter },
  };
}
