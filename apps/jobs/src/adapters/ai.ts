import type { ConfigCache, Moderator } from "@app/core";
import { applyConfig, CONFIG_KEYS, type VectorStore } from "@app/harness";
import { createModel, readModelConfig, type ModelCall, type ModelProvider } from "@app/model";

/**
 * Every model call of the jobs Worker goes through this one provider (packages/model): routes per purpose come from
 * admin config, so a model or vendor changes without a deploy. Each call is written to the `MODEL_CALLS` Analytics
 * Engine dataset when it is bound.
 */
export async function modelFor(env: Env, config: ConfigCache): Promise<ModelProvider> {
  await harnessConfig(config);
  return createModel(await readModelConfig((key, fallback) => config.get(key, fallback)), {
    ai: env.AI as unknown as { run(model: string, input: Record<string, unknown>): Promise<unknown> },
    apiKey: env.LLM_API_KEY || undefined,
    onCall: (call) => report(env, call),
  });
}

/** The harness reads its numbers from a module-level config; admin changes are merged in before each job. */
async function harnessConfig(config: ConfigCache): Promise<void> {
  const entries = await Promise.all(Object.entries(CONFIG_KEYS).map(async ([section, key]) => [section, await config.get<unknown>(key, undefined)] as const));
  applyConfig(Object.fromEntries(entries.filter(([, v]) => v !== undefined)));
}

function report(env: Env, call: ModelCall): void {
  const u = call.usage;
  (env.MODEL_CALLS as AnalyticsEngineDataset | undefined)?.writeDataPoint({
    indexes: [call.purpose],
    blobs: [call.purpose, call.model, call.ok ? "ok" : "failed", call.served ?? ""],
    doubles: [u?.inputTokens ?? 0, u?.cachedInputTokens ?? 0, u?.outputTokens ?? 0, u?.costUsd ?? 0, call.latencyMs],
  });
}

/** Text moderation on the "moderation" purpose. Llama Guard answers "safe", or "unsafe" and the categories, one a line. */
export function moderator(model: ModelProvider): Moderator {
  return {
    async check({ content }) {
      const { text } = await model.complete({ purpose: "moderation", messages: [{ role: "user", content }], temperature: 0 });
      try {
        const r = JSON.parse(text) as { safe?: boolean; categories?: string[] };
        if (r && typeof r === "object") return { allowed: r.safe !== false, labels: r.categories ?? [] };
      } catch {
        // Plain text answer
      }
      const lower = text.trim().toLowerCase();
      const unsafe = lower.startsWith("unsafe");
      return { allowed: !unsafe, labels: unsafe ? lower.split("\n").slice(1).filter(Boolean) : [] };
    },
  };
}

/** The Vectorize index as the harness's `VectorStore`, or null when it is not bound (recall then goes by shared words). */
export function vectorStore(env: Env): VectorStore | null {
  const index = env.MEMORY_VECTORS as VectorizeIndex | undefined;
  if (!index) return null;
  return {
    async upsert(vectors) {
      await index.upsert(vectors.map((v) => ({ id: v.id, values: v.values, metadata: { user: v.user, scope: v.scope } })));
    },
    async delete(ids) {
      await index.deleteByIds(ids);
    },
    async query(values, filter, k) {
      const res = await index.query(values, { topK: k, filter: { user: filter.user, scope: { $in: filter.scopes } }, returnValues: false, returnMetadata: "none" });
      return res.matches.map((m) => ({ id: m.id, score: m.score }));
    },
  };
}
