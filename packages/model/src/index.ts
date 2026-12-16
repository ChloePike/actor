export * from "./provider.ts";
export * from "./router.ts";
export * from "./config.ts";
export { OpenAICompatibleBackend, unwrapJson, type OpenAICompatibleOptions } from "./openai-compatible.ts";
export { WorkersAiBackend, type WorkersAiRunner } from "./workers-ai.ts";
export { ScriptedMedia, ScriptedProvider, type Script } from "./scripted.ts";
export * from "./media.ts";

import type { ModelConfig } from "./config.ts";
import { HyperouterMediaBackend, routedMedia, type MediaCall, type MediaModels } from "./media.ts";
import { OpenAICompatibleBackend } from "./openai-compatible.ts";
import type { ModelCall, ModelProvider } from "./provider.ts";
import { routedModel } from "./router.ts";
import { WorkersAiBackend, type WorkersAiRunner } from "./workers-ai.ts";

/**
 * The model layer as the apps build it: Workers AI from the `AI` binding, the OpenAI-compatible endpoint when admin
 * config gives it a base URL and the `LLM_API_KEY` secret is set.
 */
export function createModel(config: ModelConfig, deps: { ai?: WorkersAiRunner; apiKey?: string; onCall?: (call: ModelCall) => void }): ModelProvider {
  return routedModel({
    routes: config.routes,
    embedRoutes: config.embedRoutes,
    defaultTimeoutMs: config.timeoutMs,
    onCall: deps.onCall,
    backends: {
      "workers-ai": deps.ai ? new WorkersAiBackend(deps.ai) : undefined,
      openai: config.openai.baseUrl && deps.apiKey ? new OpenAICompatibleBackend({ baseUrl: config.openai.baseUrl, apiKey: deps.apiKey, retries: config.openai.retries }) : undefined,
    },
  });
}

/** Generated media as the apps build it: Hyperouter for images and video when `LLM_API_KEY` is set. */
export function createMedia(config: ModelConfig, deps: { apiKey?: string; onCall?: (call: MediaCall) => void }): MediaModels {
  return routedMedia({
    routes: config.mediaRoutes,
    onCall: deps.onCall,
    backends: {
      hyperouter: config.hyperouter.baseUrl && deps.apiKey ? new HyperouterMediaBackend({ baseUrl: config.hyperouter.baseUrl, apiKey: deps.apiKey, moderation: config.hyperouter.moderation }) : undefined,
    },
  });
}
