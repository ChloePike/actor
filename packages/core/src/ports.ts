/**
 * Ports for external capabilities. Domain code depends only on these interfaces;
 * Workers inject adapters, so switching vendors means writing a new adapter.
 */

/**
 * Order status change reported by the provider, already verified. refunded is a full refund; disputed a card dispute
 * (chargeback) opened against the payment, dispute_lost one the provider closed in the payer's favour, dispute_won one
 * closed in ours (or an inquiry that never became a chargeback).
 */
export type PaymentEvent = {
  kind: "order";
  eventId: string;
  orderId: string;
  status: "paid" | "failed" | "refunded" | "disputed" | "dispute_lost" | "dispute_won";
  amountMinor: number;
  currency: string;
};

/**
 * Pay-in provider. Checkout is hosted by the provider (it picks the payment method); results arrive only through the
 * webhook. orderId doubles as the provider's idempotency key.
 */
export interface PaymentProvider {
  readonly id: string;
  createCheckout(input: { orderId: string; amountMinor: number; currency: string; description: string; returnUrl: string }): Promise<{ redirectUrl: string; providerRef: string }>;
  /** Verify the signature and parse; throws AppError("bad_request") on a bad signature. null = event we ignore */
  parseWebhook(req: Request): Promise<PaymentEvent | null>;
  /**
   * Full refund of a paid order (providerRef as returned by createCheckout). Returns the "refunded" event when
   * the provider settles synchronously and sends no webhook (sandbox); otherwise null, and the webhook revokes the order.
   */
  refund(input: { orderId: string; providerRef: string; amountMinor: number; currency: string }): Promise<PaymentEvent | null>;
}

/**
 * Sends approved creator payouts in stablecoins. payoutId is the idempotency key. null means the payout is sent by
 * hand: staff send it from the treasury and record the transaction hash in the admin console (the "manual" mode, the
 * only one built in). An automated sender returns the transaction once it is broadcast.
 */
export interface StablecoinPayouts {
  readonly mode: string;
  send(input: { payoutId: string; network: string; token: string; address: string; amountMinor: number; currency: string }): Promise<{ txHash: string } | null>;
}

export const manualStablecoinPayouts: StablecoinPayouts = { mode: "manual", send: async () => null };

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
  /** Signed poster URL (see posterExpiry); issue it only for an episode the viewer may see */
  episodePosterUrl(episodeId: string): Promise<string>;
  /** Short-lived staff link to an object held in quarantine after an AI block (see playback.ts) */
  quarantineUrl(key: string): Promise<string>;
}

/** Metadata values a vector carries; only the properties with a metadata index can be filtered on. */
export type VectorMetadata = Record<string, string | number | boolean>;
export type VectorFilter = Record<string, string | number | boolean | { $eq?: string | number | boolean; $ne?: string | number | boolean; $gte?: number; $lte?: number; $in?: Array<string | number> }>;

/**
 * Removes cached copies of objects that were quarantined or deleted from Cloudflare's edge, by URL (edge-cache.ts).
 * Throws when the provider refused, so a queue job retries.
 */
export interface EdgeCache {
  purge(urls: string[]): Promise<void>;
}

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

/** A place from a geocoder: the provider's stable id, a display name, where it is, and its coordinates */
export interface GeoPlace {
  id: string;
  name: string;
  detail: string;
  lat: number;
  lng: number;
}

/** Forward place search (geo.ts adapters); `lang` is a BCP 47 tag the provider may ignore */
export interface Geocoder {
  search(query: string, opts: { lang: string; limit: number }): Promise<GeoPlace[]>;
}
