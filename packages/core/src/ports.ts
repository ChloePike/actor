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
  /** Hand payout details to the provider; we only keep its reference and a masked label */
  registerPayoutDestination(input: { accountId: string; details: Record<string, string> }): Promise<{ providerRef: string; masked: string }>;
  payout(input: { payoutId: string; amountMinor: number; currency: string; destinationRef: string }): Promise<{ providerRef: string; status: "paid" | "processing" }>;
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
}
