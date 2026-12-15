import type { LlmProvider, MemoryProvider, Moderator } from "@app/core";

/** Workers AI text generation. The model ID comes from admin config so it can be changed without a deploy. */
export function workersAiLlm(env: Env, model: string): LlmProvider {
  return {
    async complete({ system, messages, maxTokens = 400 }) {
      const out = (await env.AI.run(model as keyof AiModels, { messages: [{ role: "system", content: system }, ...messages], max_tokens: maxTokens } as never)) as { response?: string };
      return { text: (out.response ?? "").trim() };
    },
  };
}

export function workersAiModerator(env: Env, model: string): Moderator {
  return {
    async check({ content }) {
      const out = (await env.AI.run(model as keyof AiModels, { messages: [{ role: "user", content }] } as never)) as { response?: string | { safe?: boolean; categories?: string[] } };
      const r = out.response;
      if (typeof r === "object" && r) return { allowed: r.safe !== false, labels: r.categories ?? [] };
      const text = String(r ?? "").toLowerCase();
      return { allowed: !text.startsWith("unsafe"), labels: text.startsWith("unsafe") ? text.split("\n").slice(1) : [] };
    },
  };
}

/**
 * The memory system is ported from another product. Until its adapter is wired in,
 * Characters work without long-term memory.
 */
export const noMemory: MemoryProvider = {
  recall: async () => [],
  remember: async () => {},
  forgetUser: async () => {},
};
