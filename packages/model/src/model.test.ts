import { describe, expect, it } from "vitest";
import { DEFAULT_EMBED_ROUTES, DEFAULT_ROUTES, OpenAICompatibleBackend, ScriptedProvider, WorkersAiBackend, readModelConfig, routedModel, type ModelBackend, type ModelCall, type Purpose, type Route } from "./index.ts";

const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);
const routes = (r: Partial<Record<Purpose, Route>>) => ({ ...DEFAULT_ROUTES, ...r });

function openai(fetchImpl: (url: string, init: RequestInit) => Promise<Response>, extra: Partial<ConstructorParameters<typeof OpenAICompatibleBackend>[0]> = {}) {
  return new OpenAICompatibleBackend({ baseUrl: "https://gw.example/compat/", apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch, ...extra });
}

describe("OpenAI-compatible backend", () => {
  it("routes purposes to models and sends JSON mode", async () => {
    const seen: { url: string; body: Record<string, unknown> }[] = [];
    const backend = openai(async (url, init) => {
      seen.push({ url, body: JSON.parse(init.body as string) });
      return json({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } });
    });
    const p = routedModel({ routes: routes({ reply: { provider: "openai", model: "big" }, memory: { provider: "openai", model: "small" } }), embedRoutes: DEFAULT_EMBED_ROUTES, backends: { openai: backend }, defaultTimeoutMs: 1000 });
    expect(await p.complete({ purpose: "reply", messages: [] })).toEqual({ text: "ok", usage: { inputTokens: 3, outputTokens: 1 } });
    await p.complete({ purpose: "memory", messages: [], json: true });
    expect(seen[0]!.url).toBe("https://gw.example/compat/chat/completions");
    expect(seen.map((s) => s.body.model)).toEqual(["big", "small"]);
    expect(seen[1]!.body.response_format).toEqual({ type: "json_object" });
  });

  it("reads the answer inside a JSON-mode echo, {type: json_object, content}, and leaves other JSON alone", async () => {
    const answers = [JSON.stringify({ type: "json_object", content: '{"a":"x"}' }), '{"type":"json_object","content":"a","more":1}', JSON.stringify({ type: "json_object", content: "plain" })];
    const b = openai(async () => json({ choices: [{ message: { content: answers.shift() } }] }));
    expect((await b.complete({ purpose: "memory", messages: [], json: true }, "m")).text).toBe('{"a":"x"}');
    expect((await b.complete({ purpose: "memory", messages: [], json: true }, "m")).text).toBe('{"type":"json_object","content":"a","more":1}');
    // Not in JSON mode: the text is the reply, whatever it looks like.
    expect((await b.complete({ purpose: "reply", messages: [] }, "m")).text).toBe(JSON.stringify({ type: "json_object", content: "plain" }));
  });

  it("retries unbilled failures once, drops JSON mode when a model refuses it, and reports cost", async () => {
    const bodies: Record<string, unknown>[] = [];
    const replies = [
      json({ error: { code: "rate_limited" } }, { status: 429, headers: { "retry-after": "1" } }),
      json({ error: { code: "unsupported_parameter", param: "response_format" } }, { status: 400 }),
      json({ choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.0001, prompt_tokens_details: { cached_tokens: 8 } } }),
    ];
    const waits: number[] = [];
    const b = openai(
      async (_u, init) => {
        bodies.push(JSON.parse(init.body as string));
        return replies.shift()!;
      },
      { extraBody: () => ({ models: ["backup"] }), sleep: async (ms) => void waits.push(ms) },
    );
    const r = await b.complete({ purpose: "memory", messages: [], json: true }, "m");
    expect(r.usage).toEqual({ inputTokens: 10, outputTokens: 2, cachedInputTokens: 8, costUsd: 0.0001 });
    expect(waits).toEqual([1000]);
    expect(bodies.map((x) => !!x.response_format)).toEqual([true, true, false]);
    expect(bodies.every((x) => (x.models as string[])[0] === "backup")).toBe(true);
  });

  it("does not retry failures that may already be billed, and throws on HTTP errors", async () => {
    let calls = 0;
    const b = openai(async () => {
      calls++;
      return json({ error: { code: "upstream_error" } }, { status: 503 });
    }, { sleep: async () => {} });
    await expect(b.complete({ purpose: "reply", messages: [] }, "m")).rejects.toMatchObject({ status: 503, code: "upstream_error" });
    expect(calls).toBe(1);
    await expect(openai(async () => new Response("nope", { status: 429 }), { retries: 0 }).complete({ purpose: "reply", messages: [] }, "m")).rejects.toThrow(/429/);
  });

  it("embeds through /embeddings in input order", async () => {
    const b = openai(async () => json({ data: [{ index: 1, embedding: [2] }, { index: 0, embedding: [1] }] }));
    expect(await b.embed(["a", "b"], "e")).toEqual([[1], [2]]);
  });
});

describe("router", () => {
  it("hedges a slow request over the other route, takes the first answer and cancels the other", async () => {
    const asked: { model: string; signal: AbortSignal }[] = [];
    const calls: ModelCall[] = [];
    // Each route answers after the delay its model id names, or fails for "down".
    const backend: ModelBackend = {
      async complete(_req, model, signal) {
        asked.push({ model, signal: signal! });
        if (model === "down") throw new Error("down");
        await new Promise((r) => setTimeout(r, model === "slow" ? 200 : 5));
        return { text: model };
      },
    };
    const make = (model: string) => routedModel({ routes: routes({ classify: { provider: "x", model, hedge: "fast" } }), embedRoutes: DEFAULT_EMBED_ROUTES, backends: { x: backend }, defaultTimeoutMs: 5000, onCall: (c) => calls.push(c) });
    const p = make("slow");
    expect((await p.complete({ purpose: "classify", messages: [], hedgeAfterMs: 20 })).text).toBe("fast");
    expect(asked.map((a) => a.model)).toEqual(["slow", "fast"]);
    expect(asked[0]!.signal.aborted).toBe(true);
    // Fast enough, no second request; with no hedge asked for, never one.
    asked.length = 0;
    expect((await p.complete({ purpose: "classify", messages: [], hedgeAfterMs: 1000 })).text).toBe("slow");
    expect((await p.complete({ purpose: "classify", messages: [] })).text).toBe("slow");
    expect(asked.map((a) => a.model)).toEqual(["slow", "slow"]);
    // A first route that fails asks the second at once.
    calls.length = 0;
    expect((await make("down").complete({ purpose: "classify", messages: [], hedgeAfterMs: 10_000 })).text).toBe("fast");
    expect(calls.map((c) => [c.model, c.ok])).toEqual([["down", false], ["fast", true]]);
  });

  it("reports one call per complete with usage, outcome and latency, and fails a route past its timeout", async () => {
    const calls: ModelCall[] = [];
    const backend: ModelBackend = {
      async complete(req) {
        if (req.purpose === "check") await new Promise((r) => setTimeout(r, 200));
        return { text: "hi", model: "big-backup", usage: { inputTokens: 10, outputTokens: 2 } };
      },
    };
    const p = routedModel({ routes: routes({ reply: { provider: "x", model: "big" }, check: { provider: "x", model: "big", timeoutMs: 20 } }), embedRoutes: DEFAULT_EMBED_ROUTES, backends: { x: backend }, defaultTimeoutMs: 5000, onCall: (c) => calls.push(c) });
    await p.complete({ purpose: "reply", messages: [] });
    await expect(p.complete({ purpose: "check", messages: [] })).rejects.toMatchObject({ code: "timeout" });
    expect(calls[0]).toMatchObject({ purpose: "reply", provider: "x", model: "big", served: "big-backup", ok: true, usage: { inputTokens: 10, outputTokens: 2 } });
    expect(calls[1]).toMatchObject({ purpose: "check", ok: false, served: undefined });
  });

  it("refuses a route to a backend that is not configured", async () => {
    const p = routedModel({ routes: routes({ reply: { provider: "openai", model: "m" } }), embedRoutes: DEFAULT_EMBED_ROUTES, backends: {}, defaultTimeoutMs: 1000 });
    await expect(p.complete({ purpose: "reply", messages: [] })).rejects.toMatchObject({ code: "unsupported" });
  });

  it("reads admin config over the defaults, purpose by purpose", async () => {
    const stored: Record<string, unknown> = { "ai.models": { reply: { provider: "openai", model: "r" } }, "ai.openai": { baseUrl: "https://x" } };
    const c = await readModelConfig(async (key, fallback) => (stored[key] ?? fallback) as never);
    expect(c.routes.reply).toEqual({ provider: "openai", model: "r" });
    expect(c.routes.memory).toEqual(DEFAULT_ROUTES.memory);
    expect(c.openai).toEqual({ baseUrl: "https://x", retries: 1 });
  });
});

describe("Workers AI backend", () => {
  it("sends the chat as messages, hands on object answers as JSON and embeds in one call", async () => {
    const runs: [string, Record<string, unknown>][] = [];
    const answers: unknown[] = [{ response: "hello", usage: { prompt_tokens: 4, completion_tokens: 1 } }, { response: { safe: false, categories: ["S1"] } }, { data: [[1, 2], [3, 4]] }];
    const b = new WorkersAiBackend({ run: async (model, input) => (runs.push([model, input]), answers.shift()) });
    expect(await b.complete({ purpose: "reply", messages: [{ role: "user", content: "hi" }], json: true, maxTokens: 9 }, "@cf/m")).toEqual({ text: "hello", model: "@cf/m", usage: { inputTokens: 4, outputTokens: 1 } });
    expect(runs[0]![1]).toMatchObject({ messages: [{ role: "user", content: "hi" }], max_tokens: 9, response_format: { type: "json_object" } });
    expect(JSON.parse((await b.complete({ purpose: "moderation", messages: [] }, "@cf/guard")).text)).toEqual({ safe: false, categories: ["S1"] });
    expect(await b.embed(["a", "b"], "@cf/e")).toEqual([[1, 2], [3, 4]]);
  });
  it("puts images with the last user message and asks for the schema", async () => {
    let input: Record<string, unknown> = {};
    const b = new WorkersAiBackend({ run: async (_model, i) => ((input = i), { response: { labels: [] } }) });
    const schema = { type: "object" };
    await b.complete({ purpose: "moderation_image", messages: [{ role: "user", content: "look" }], images: ["data:image/jpeg;base64,AA"], schema }, "@cf/v");
    expect(input).toMatchObject({
      messages: [{ role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,AA" } }] }],
      response_format: { type: "json_schema", json_schema: schema },
    });
  });
});

describe("scripted provider", () => {
  it("puts texts that share words near each other", async () => {
    const [a, b, c] = await new ScriptedProvider().embed(["peanut allergy", "allergic to peanut butter", "train to Leeds"]);
    const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i]!, 0);
    expect(dot(a!, b!)).toBeGreaterThan(dot(a!, c!));
  });
});
