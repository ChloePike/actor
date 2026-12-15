/**
 * Ports for external capabilities. Domain code depends only on these interfaces;
 * Workers inject adapters, so switching vendors means writing a new adapter.
 */

/** Local payment provider */
export interface PaymentProvider {
  readonly id: string;
  createCheckout(input: { orderId: string; amountMinor: number; currency: string; description: string; returnUrl: string }): Promise<{ redirectUrl: string; providerRef: string }>;
  /** Verify and parse a webhook into an idempotent event */
  parseWebhook(req: Request): Promise<{ eventId: string; orderId: string; status: "paid" | "failed" | "refunded"; amountMinor: number }>;
  payout(input: { payoutId: string; amountMinor: number; currency: string; destination: Record<string, string> }): Promise<{ providerRef: string }>;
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

/** Moderation for Character personas, posts and media */
export interface Moderator {
  check(input: { kind: "text" | "image"; content: string }): Promise<{ allowed: boolean; labels: string[] }>;
}

export interface Mailer {
  send(input: { to: string; subject: string; text: string; html?: string }): Promise<void>;
}

/** Media storage: issues direct-upload URLs so bytes never pass through a Worker */
export interface MediaStore {
  presignPut(input: { key: string; contentType: string; maxBytes: number }): Promise<{ url: string; headers: Record<string, string> }>;
  publicUrl(key: string): string;
  /** Short-lived signed URL of an episode's HLS playlist; episodes live in a private bucket (see playback.ts) */
  episodePlaybackUrl(episodeId: string): Promise<string>;
  episodePosterUrl(episodeId: string): string;
}
