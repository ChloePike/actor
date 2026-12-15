import type { ConfigCache } from "@app/core";
import { flushUsage } from "@app/domain/analytics";
import type { Ctx } from "@app/domain/context";
import { createModel, readModelConfig, ScriptedProvider, type ModelCall, type ModelProvider } from "@app/model";

/**
 * The model for the few calls made on a request path (the composer's copywriting help), on the same admin-config
 * routes as the jobs Worker. Each call goes to `MODEL_CALLS` and into the daily cost record.
 */
export async function requestModel(env: Env, config: ConfigCache, ctx: Ctx, waitUntil: (p: Promise<unknown>) => void): Promise<ModelProvider> {
  if (env.MODEL_PROVIDER === "scripted") return new ScriptedProvider();
  return createModel(await readModelConfig((key, fallback) => config.get(key, fallback)), {
    ai: env.AI as unknown as { run(model: string, input: Record<string, unknown>): Promise<unknown> },
    apiKey: env.LLM_API_KEY || undefined,
    onCall: (call: ModelCall) => {
      const u = call.usage;
      (env.MODEL_CALLS as AnalyticsEngineDataset | undefined)?.writeDataPoint({
        indexes: [call.purpose],
        blobs: [call.purpose, call.model, call.ok ? "ok" : "failed", call.served ?? ""],
        doubles: [u?.inputTokens ?? 0, u?.cachedInputTokens ?? 0, u?.outputTokens ?? 0, u?.costUsd ?? 0, call.latencyMs],
      });
      waitUntil(flushUsage(ctx, [{ call, at: Date.now() }]).catch((e) => ctx.log.error("usage.flush_failed", { err: String(e) })));
    },
  });
}
