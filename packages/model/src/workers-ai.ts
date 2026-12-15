import { ModelError, withImages, type CompletionRequest, type CompletionResult, type ModelBackend } from "./provider.ts";

/** The part of the Workers AI binding this backend uses; the app passes `env.AI`. */
export interface WorkersAiRunner {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

/**
 * Workers AI text generation and embeddings. JSON mode is asked for with `response_format`, which the models that
 * don't take it ignore; the JSON callers strip fences and validate either way.
 */
export class WorkersAiBackend implements ModelBackend {
  constructor(private readonly ai: WorkersAiRunner) {}

  async complete(req: CompletionRequest, model: string): Promise<CompletionResult> {
    const out = (await this.ai.run(model, {
      messages: withImages(req.messages, req.images),
      max_tokens: req.maxTokens,
      temperature: req.temperature,
      ...(req.schema ? { response_format: { type: "json_schema", json_schema: req.schema } } : req.json ? { response_format: { type: "json_object" } } : {}),
    })) as { response?: unknown; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    // Some models (Llama Guard) answer with an object; it is handed on as JSON text.
    const r = out.response;
    const text = typeof r === "string" ? r : r && typeof r === "object" ? JSON.stringify(r) : "";
    if (!text.trim()) throw new ModelError("Model returned no text");
    const u = out.usage;
    return { text, model, ...(u ? { usage: { inputTokens: u.prompt_tokens ?? 0, outputTokens: u.completion_tokens ?? 0 } } : {}) };
  }

  async embed(texts: string[], model: string): Promise<number[][]> {
    const out = (await this.ai.run(model, { text: texts })) as { data?: number[][] };
    if (!out.data || out.data.length !== texts.length) throw new ModelError("Embedding returned no vectors");
    return out.data;
  }
}
