import type { PendingPostEntry, StaffRole } from "@app/contracts";
import { AppError, type ConfigCache, type DbSessions, type EventLog, type JobBus, type Logger, type MediaStore, type PaymentProvider, type PublicCache, type StablecoinPayouts, type VectorIndex } from "@app/core";
import type { ModelProvider } from "@app/model";
import type { RateLimiter } from "./moderation/limits.ts";
import type { RecommendStore } from "./recommend/state.ts";

/** Realtime port, implemented with Durable Objects by the Worker layer */
export interface RealtimePort {
  /** Push to every live connection of an account (notifications, unread counts, feed hints) */
  toAccount(accountId: string, event: RealtimeEvent): Promise<void>;
  /**
   * Counter delta, merged by CounterShard instead of writing D1 directly. key is a post id, episodeCounterKey() for
   * an episode, whose comment count rides the "replies" field, or commentCounterKey() for an episode comment's likes.
   */
  bumpCounter(key: string, field: "likes" | "replies" | "reposts" | "views", delta: number): Promise<void>;
  /** The account's recently watched series, kept in its UserHub (drama "Continue watching"). Unset outside the API. */
  watching?: {
    record(accountId: string, seriesId: string, episode: number, at: number): Promise<void>;
    recent(accountId: string, limit: number): Promise<Array<{ seriesId: string; episode: number; at: number }>>;
    /** Last episode of the series the account played to the end, null if none is kept */
    last(accountId: string, seriesId: string): Promise<number | null>;
  };
  /**
   * Posts accepted but not yet written to D1 (posts.publishAsync), kept in the author's UserHub so the author sees them
   * at once. Unset outside the API and jobs; publishing is then synchronous.
   */
  pendingPosts?: {
    /** Throws rate_limited while the account has too many unwritten posts */
    put(accountId: string, entry: Omit<PendingPostEntry, "doneAt" | "error">): Promise<void>;
    /** Newest first, at most 20; settled entries stay for a minute so replicas catch up */
    list(accountId: string): Promise<PendingPostEntry[]>;
    /** The write finished (`error` null) or failed for good (an error code) */
    settle(accountId: string, postId: string, error: string | null): Promise<void>;
  };
}

export type RealtimeEvent =
  | { kind: "notification"; id: string; type: string; actorId: string; subjectId: string; createdAt: number }
  | { kind: "feed_hint"; newItems: number }
  | { kind: "config_changed"; version: number };

/**
 * What the recommender runs on. Each part is optional: without the index or the model (local dev, tests) the feeds
 * fall back to trending plus affinity, and without the store to plain trending.
 */
export interface RecommendPorts {
  vectors?: VectorIndex;
  store?: RecommendStore;
  events?: EventLog;
  /** Only the jobs Worker embeds (at write time); request paths never call the model. */
  model?: Pick<ModelProvider, "embed">;
}

/** Per-request context. Domain functions depend on nothing else. */
export interface Ctx {
  db: DbSessions;
  jobs: JobBus;
  config: ConfigCache;
  realtime: RealtimePort;
  media: MediaStore;
  payments: PaymentProvider;
  /** Sends approved payouts (manualStablecoinPayouts: staff send them by hand) */
  stablecoins: StablecoinPayouts;
  log: Logger;
  recommend?: RecommendPorts;
  /** Public snapshots (KV); unset in tests and local runs without the binding, where every read goes to D1 */
  publicCache?: PublicCache;
  /** Per-account action counters (UserHub); without it actions are not rate-limited */
  rate?: RateLimiter;
  /** Hostnames of our own origins (site, media, admin): links to them are not shortened */
  ownHosts?: string[];
  now: number;
  /** Signed-in account, or null */
  viewer: { id: string; tier: number; role?: StaffRole } | null;
}

export function requireViewer(ctx: Ctx): NonNullable<Ctx["viewer"]> {
  if (!ctx.viewer) throw new AppError("unauthorized");
  return ctx.viewer;
}
