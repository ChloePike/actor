// The only way the platform talks to a language model. Every call names its purpose, and the purpose picks the model
// (admin config `ai.models`, see README.md), so models change without a deploy.

export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

/**
 * What a completion is for:
 *   reply       a Character's chat reply (and the review's rewrites of it)
 *   classify    the read of the user's newest texts beside every reply (harness labels)
 *   check       the review's checks of a draft: history, banned themes, the constitution
 *   owncheck    the read of a Character's own texts before they go
 *   locate      which country's crisis line to give
 *   memory      memory extraction and rewriting summaries without a deleted note
 *   night       the nightly pass: recap and story, the dream (first text, feeling, plans, notes sorted), the feeling check
 *   comment     a Character's comment under a post
 *   post        a Character's own post
 *   reply_nsfw        a Character's reply on an explicit turn (NSFW Character, adult viewer; harness/turn.ts)
 *   moderation        text moderation of personas and posts
 *   moderation_image  image moderation (a vision model; the image goes in `images`)
 *   image_text        the text and QR code read from an uploaded picture, for the spam scan (a vision model)
 *   copy        copywriting help in the post composer: rewrite, expand, shorten, hashtag suggestions
 */
export const PURPOSES = ["reply", "reply_nsfw", "classify", "check", "owncheck", "locate", "memory", "night", "comment", "post", "moderation", "moderation_image", "image_text", "copy"] as const;
export type Purpose = (typeof PURPOSES)[number];

/**
 * What an embedding is for: `memory` is recall by meaning of a relationship's notes; `recommend` is the feed's
 * content vectors (posts and series), whose dimensions must match the recommendation Vectorize index.
 */
export const EMBED_PURPOSES = ["memory", "recommend"] as const;
export type EmbedPurpose = (typeof EMBED_PURPOSES)[number];

export interface CompletionRequest {
  purpose: Purpose;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  /** Ask for a JSON object response. */
  json?: boolean;
  /** Ask for JSON matching this JSON Schema (implies `json`). */
  schema?: Record<string, unknown>;
  /** Images (data: URLs) shown with the last user message, for vision models. */
  images?: string[];
  /**
   * No answer this many ms after asking: the model is asked once more over the purpose's hedge route, and the first
   * answer wins (the other is cancelled). For the small calls a reply waits on.
   */
  hedgeAfterMs?: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  costUsd?: number;
}

export interface CompletionResult {
  text: string;
  /** The model that answered, as the provider names it: a fallback route answers under its own id. */
  model?: string;
  usage?: Usage;
}

export interface ModelProvider {
  complete(req: CompletionRequest): Promise<CompletionResult>;
  /** One vector per text. Unset: recall by meaning is off and recall stays on shared words. */
  embed?(texts: string[], purpose: EmbedPurpose): Promise<number[][]>;
}

/** One way of reaching models (an OpenAI-compatible endpoint, Workers AI). The router picks the model id. */
export interface ModelBackend {
  complete(req: CompletionRequest, model: string, signal?: AbortSignal): Promise<CompletionResult>;
  embed?(texts: string[], model: string): Promise<number[][]>;
}

/** One `complete` as reported after it settles (`onCall`): the apps write it to Analytics Engine when bound. */
export interface ModelCall {
  purpose: Purpose | `embed:${EmbedPurpose}`;
  provider: string;
  /** The model asked for. */
  model: string;
  /** The model that answered (`CompletionResult.model`). Unset on a failure, or when the provider doesn't say. */
  served?: string;
  ok: boolean;
  latencyMs: number;
  usage?: Usage;
}

export class ModelError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) {
    super(message);
    this.name = "ModelError";
  }
}

/** A model's JSON answer without the Markdown fences some models put around it. */
export function stripFences(s: string): string {
  return s.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
}

/** The messages as the chat APIs take them: images, if any, go with the last user message as content parts. */
export function withImages(messages: ChatMessage[], images: string[] | undefined): Array<{ role: ChatRole; content: unknown }> {
  if (!images?.length) return messages;
  const last = messages.findLastIndex((m) => m.role === "user");
  return messages.map((m, i) => (i === last ? { role: m.role, content: [{ type: "text", text: m.content }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))] } : m));
}
