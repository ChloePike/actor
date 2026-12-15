import { MODERATION_LABELS, type LlmProvider, type MemoryProvider, type ModerationLabel, type Moderator } from "@app/core";

/** Workers AI text generation. The model ID comes from admin config so it can be changed without a deploy. */
export function workersAiLlm(env: Env, model: string): LlmProvider {
  return {
    async complete({ system, messages, maxTokens = 400 }) {
      const out = (await env.AI.run(model as keyof AiModels, { messages: [{ role: "system", content: system }, ...messages], max_tokens: maxTokens } as never)) as { response?: string };
      return { text: (out.response ?? "").trim() };
    },
  };
}

/** Llama Guard 3 hazard codes mapped to the shared label vocabulary (MODERATION_LABELS) */
const LLAMA_GUARD: Record<string, ModerationLabel> = {
  s1: "violent_crimes",
  s2: "non_violent_crimes",
  s3: "sex_crimes",
  s4: "child_sexual_exploitation",
  s5: "defamation",
  s6: "specialized_advice",
  s7: "privacy",
  s8: "intellectual_property",
  s9: "indiscriminate_weapons",
  s10: "hate",
  s11: "self_harm",
  s12: "sexual",
  s13: "elections",
  s14: "code_interpreter_abuse",
};

/** Text moderation with a Llama Guard model. Its verdict has no scores; the domain applies the thresholds. */
export function workersAiModerator(env: Env, model: string): Moderator {
  return {
    async check({ content }) {
      const out = (await env.AI.run(model as keyof AiModels, { messages: [{ role: "user", content }] } as never)) as { response?: string | { safe?: boolean; categories?: string[] } };
      const r = out.response;
      const codes = typeof r === "object" && r ? (r.categories ?? []) : String(r ?? "").toLowerCase().startsWith("unsafe") ? String(r).split(/[\n,]/).slice(1) : [];
      const labels = codes.map((c) => LLAMA_GUARD[c.trim().toLowerCase()]).filter((l): l is ModerationLabel => !!l);
      return { allowed: labels.length === 0, labels };
    },
  };
}

const IMAGE_PROMPT = `You are an image safety classifier. Look at the image and report which of these labels apply, each with a confidence from 0 to 1: ${MODERATION_LABELS.join(", ")}. "sexual" is adult nudity or sexual activity between adults. "real_person_sexual" is sexual content showing a real, identifiable person (for example a celebrity), including AI-generated likenesses. "child_sexual_exploitation" is any sexualized depiction of a minor. Report only labels with confidence of at least 0.1. Answer with JSON only.`;

/**
 * Image moderation with a Workers AI vision model, prompted with the shared label vocabulary. content is a data: URL
 * (the model does not fetch HTTP URLs); callers send a downscaled copy.
 */
export function workersAiImageModerator(env: Env, model: string): Moderator {
  return {
    async check({ content }) {
      const out = (await env.AI.run(
        model as keyof AiModels,
        {
          messages: [{ role: "user", content: [{ type: "text", text: IMAGE_PROMPT }, { type: "image_url", image_url: { url: content } }] }],
          response_format: {
            type: "json_schema",
            json_schema: {
              type: "object",
              properties: { labels: { type: "array", items: { type: "object", properties: { label: { type: "string", enum: MODERATION_LABELS }, score: { type: "number" } }, required: ["label", "score"] } } },
              required: ["labels"],
            },
          },
          max_tokens: 200,
          temperature: 0,
        } as never,
      )) as { response?: string | { labels?: Array<{ label?: string; score?: number }> } };
      const r = typeof out.response === "string" ? (JSON.parse(out.response) as { labels?: Array<{ label?: string; score?: number }> }) : (out.response ?? {});
      const scores: Record<string, number> = {};
      for (const l of r.labels ?? []) if (l.label && (MODERATION_LABELS as readonly string[]).includes(l.label)) scores[l.label] = Math.max(scores[l.label] ?? 0, Number(l.score) || 0);
      const labels = Object.keys(scores);
      return { allowed: labels.length === 0, labels, scores };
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
