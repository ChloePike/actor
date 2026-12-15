/**
 * Ports for external capabilities. Domain code depends only on these interfaces;
 * Workers inject adapters, so switching vendors means writing a new adapter.
 */

/** Order or payout status change reported by the provider, already verified */
export type PaymentEvent =
  | { kind: "order"; eventId: string; orderId: string; status: "paid" | "failed" | "refunded"; amountMinor: number; currency: string }
  | { kind: "payout"; eventId: string; payoutId: string; status: "paid" | "failed" };

/**
 * Local payment provider. Checkout is hosted by the provider (it picks the payment method);
 * results arrive only through the webhook. orderId and payoutId double as the provider's idempotency keys.
 */
export interface PaymentProvider {
  readonly id: string;
  createCheckout(input: { orderId: string; amountMinor: number; currency: string; description: string; returnUrl: string }): Promise<{ redirectUrl: string; providerRef: string }>;
  /** Verify the signature and parse; throws AppError("bad_request") on a bad signature. null = event we ignore */
  parseWebhook(req: Request): Promise<PaymentEvent | null>;
  /**
   * Payout details are collected on the provider's own page (we never see them). Pass the existing
   * reference to resume an unfinished onboarding.
   */
  startPayoutOnboarding(input: { accountId: string; providerRef: string | null; returnUrl: string }): Promise<{ providerRef: string; redirectUrl: string }>;
  /** Whether the destination can receive payouts yet, with a label for the UI (masked may be empty) */
  payoutDestination(providerRef: string): Promise<{ ready: boolean; method: "bank_account" | "card"; masked: string }>;
  payout(input: { payoutId: string; amountMinor: number; currency: string; destinationRef: string }): Promise<{ providerRef: string; status: "paid" | "processing" }>;
  /**
   * Full refund of a paid order (providerRef as returned by createCheckout). Returns the "refunded" event when
   * the provider settles synchronously and sends no webhook (sandbox); otherwise null, and the webhook revokes the order.
   */
  refund(input: { orderId: string; providerRef: string; amountMinor: number; currency: string }): Promise<PaymentEvent | null>;
}

/** Memory system ported from another product; only the interface lives here */
export interface MemoryProvider {
  recall(input: { characterId: string; userId: string; query: string; limit?: number }): Promise<Array<{ text: string; score: number }>>;
  remember(input: { characterId: string; userId: string; text: string; source: "chat" | "post" | "comment" }): Promise<void>;
  forgetUser(input: { userId: string }): Promise<void>;
}

/** Text generation for Character replies */
export interface LlmProvider {
  complete(input: { system: string; messages: Array<{ role: "user" | "assistant"; content: string }>; maxTokens?: number; nsfw?: boolean }): Promise<{ text: string }>;
}

/**
 * Moderation for Character personas, posts and media. For images, content is a data: URL of a downscaled copy.
 * Labels use the MODERATION_LABELS vocabulary; scores (0-1) are optional and default to 1. Whether a label blocks is
 * decided by the domain against admin config (moderation.thresholds), not by the adapter: `allowed` is only the
 * model's own verdict.
 */
export interface Moderator {
  check(input: { kind: "text" | "image"; content: string }): Promise<{ allowed: boolean; labels: string[]; scores?: Record<string, number> }>;
}

/** Shared label vocabulary for text and image moderation (Llama Guard hazard categories plus the spec's real-person rule) */
export const MODERATION_LABELS = [
  "violent_crimes",
  "non_violent_crimes",
  "sex_crimes",
  "child_sexual_exploitation",
  "defamation",
  "specialized_advice",
  "privacy",
  "intellectual_property",
  "indiscriminate_weapons",
  "hate",
  "self_harm",
  "sexual",
  "elections",
  "code_interpreter_abuse",
  "real_person_sexual",
] as const;
export type ModerationLabel = (typeof MODERATION_LABELS)[number];

export interface Mailer {
  send(input: { to: string; subject: string; text: string; html?: string }): Promise<void>;
}

/** Media storage: issues direct-upload URLs so bytes never pass through a Worker */
export interface MediaStore {
  /** bucket defaults to the public media bucket; "episodes" is the private one (studio sources) */
  presignPut(input: { key: string; contentType: string; maxBytes: number; bucket?: "media" | "episodes" }): Promise<{ url: string; headers: Record<string, string> }>;
  publicUrl(key: string): string;
  /** Short-lived signed URL of an episode's HLS playlist; episodes live in a private bucket (see playback.ts) */
  episodePlaybackUrl(episodeId: string): Promise<string>;
  episodePosterUrl(episodeId: string): string;
}

/** Metadata values a vector carries; only the properties with a metadata index can be filtered on. */
export type VectorMetadata = Record<string, string | number | boolean>;
export type VectorFilter = Record<string, string | number | boolean | { $eq?: string | number | boolean; $ne?: string | number | boolean; $gte?: number; $lte?: number; $in?: Array<string | number> }>;

/** Nearest-neighbour index over content embeddings (Vectorize) */
export interface VectorIndex {
  query(vector: number[], opts: { topK: number; filter?: VectorFilter }): Promise<Array<{ id: string; score: number }>>;
  getByIds(ids: string[]): Promise<Array<{ id: string; values: number[] }>>;
  upsert(vectors: Array<{ id: string; values: number[]; metadata: VectorMetadata }>): Promise<void>;
  deleteByIds(ids: string[]): Promise<void>;
}

/** Append-only analytics events (Analytics Engine): one index (the sampling key), string and number columns */
export interface EventLog {
  write(point: { index: string; blobs: string[]; doubles: number[] }): void;
}
