import { ModelError, withImages, type CompletionRequest, type CompletionResult, type ModelBackend } from "./provider.ts";

export interface OpenAICompatibleOptions {
  /** e.g. https://api.example.com/v1, or a Cloudflare AI Gateway compat endpoint. Admin config `ai.openai.base_url`. */
  baseUrl: string;
  /** The `LLM_API_KEY` secret. */
  apiKey: string;
  /** Provider-specific request fields per call (fallback models, reasoning effort, routing). */
  extraBody?: (req: CompletionRequest, model: string) => Record<string, unknown>;
  /** Extra attempts for errors the provider says weren't billed (rate limits, no provider available). */
  retries?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

interface ErrorBody {
  error?: { code?: string; message?: string; param?: string };
}

/** Errors worth one more try: nothing was generated, so nothing was billed. */
const RETRYABLE = new Set(["rate_limited", "venue_busy", "all_venues_failed"]);
const MAX_RETRY_WAIT_MS = 5_000;

/** Talks to any OpenAI-compatible /chat/completions and /embeddings endpoint. */
export class OpenAICompatibleBackend implements ModelBackend {
  constructor(private readonly opts: OpenAICompatibleOptions) {}

  async complete(req: CompletionRequest, model: string, signal?: AbortSignal): Promise<CompletionResult> {
    let json = !!req.json || !!req.schema;
    let retriesLeft = this.opts.retries ?? 1;
    for (;;) {
      const res = await this.post(
        "/chat/completions",
        {
          model,
          messages: withImages(req.messages, req.images),
          max_tokens: req.maxTokens,
          temperature: req.temperature,
          ...(json ? { response_format: req.schema ? { type: "json_schema", json_schema: { name: "answer", schema: req.schema } } : { type: "json_object" } } : {}),
          ...this.opts.extraBody?.(req, model),
        },
        signal,
      );
      if (res.ok) return json ? unwrapJson(parseCompletion(await res.json())) : parseCompletion(await res.json());

      const text = await res.text();
      const err = parseError(text);
      // Some models don't take JSON mode; our JSON callers already strip fences and validate, so ask again without it.
      if (json && res.status === 400 && err.code === "unsupported_parameter" && (!err.param || err.param === "response_format")) {
        json = false;
        continue;
      }
      if (retriesLeft > 0 && isRetryable(res, err.code)) {
        retriesLeft--;
        await (this.opts.sleep ?? sleep)(retryDelayMs(res));
        continue;
      }
      throw new ModelError(`Model call failed (${res.status}${err.code ? ` ${err.code}` : ""}): ${text.slice(0, 300)}`, res.status, err.code);
    }
  }

  async embed(texts: string[], model: string): Promise<number[][]> {
    const res = await this.post("/embeddings", { model, input: texts });
    if (!res.ok) throw new ModelError(`Embedding failed (${res.status}): ${(await res.text()).slice(0, 300)}`, res.status);
    const data = ((await res.json()) as { data?: { index: number; embedding: number[] }[] }).data ?? [];
    return [...data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  }

  private post(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    return (this.opts.fetchImpl ?? fetch)(`${this.opts.baseUrl.replace(/\/$/, "")}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.apiKey}` },
      body: JSON.stringify(body),
      signal,
    });
  }
}

/**
 * In JSON mode the model now and then echoes the mode back around its answer, {"type":"json_object","content":"{...}"}:
 * read as is, the whole answer would be lost. The inner JSON is the answer.
 */
export function unwrapJson(r: CompletionResult): CompletionResult {
  try {
    const o = JSON.parse(r.text.trim()) as { type?: unknown; content?: unknown };
    if (o && o.type === "json_object" && typeof o.content === "string" && Object.keys(o).length === 2) return { ...r, text: o.content };
  } catch {
    // Not JSON at all: the caller's own reading (fences, validation) handles it.
  }
  return r;
}

function parseCompletion(body: unknown): CompletionResult {
  const b = body as {
    model?: string;
    choices?: { message?: { content?: string | null } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number; prompt_tokens_details?: { cached_tokens?: number } };
  };
  const text = b.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) throw new ModelError("Model returned no text");
  const u = b.usage;
  return {
    text,
    ...(typeof b.model === "string" ? { model: b.model } : {}),
    usage: u
      ? {
          inputTokens: u.prompt_tokens ?? 0,
          outputTokens: u.completion_tokens ?? 0,
          ...(u.prompt_tokens_details?.cached_tokens !== undefined ? { cachedInputTokens: u.prompt_tokens_details.cached_tokens } : {}),
          ...(typeof u.cost === "number" ? { costUsd: u.cost } : {}),
        }
      : undefined,
  };
}

function parseError(text: string): { code?: string; param?: string } {
  try {
    const e = (JSON.parse(text) as ErrorBody).error;
    return { code: e?.code, param: e?.param };
  } catch {
    return {};
  }
}

function isRetryable(res: Response, code: string | undefined): boolean {
  if (res.headers.get("x-should-retry") === "false") return false;
  if (code) return RETRYABLE.has(code);
  return res.status === 429;
}

function retryDelayMs(res: Response): number {
  const s = Number(res.headers.get("retry-after"));
  return Number.isFinite(s) && s > 0 ? Math.min(s * 1000, MAX_RETRY_WAIT_MS) : 500;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
