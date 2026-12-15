import { AppError, type ConfigCache, type DbSessions, type JobBus, type Logger, type MediaStore, type PaymentProvider } from "@app/core";

/** Realtime port, implemented with Durable Objects by the Worker layer */
export interface RealtimePort {
  /** Push to every live connection of an account (notifications, unread counts, feed hints) */
  toAccount(accountId: string, event: RealtimeEvent): Promise<void>;
  /**
   * Counter delta, merged by CounterShard instead of writing D1 directly. key is a post id, or episodeCounterKey()
   * for an episode, whose comment count rides the "replies" field.
   */
  bumpCounter(key: string, field: "likes" | "replies" | "reposts" | "views", delta: number): Promise<void>;
}

export type RealtimeEvent =
  | { kind: "notification"; id: string; type: string; actorId: string; subjectId: string; createdAt: number }
  | { kind: "feed_hint"; newItems: number }
  | { kind: "config_changed"; version: number };

/** Per-request context. Domain functions depend on nothing else. */
export interface Ctx {
  db: DbSessions;
  jobs: JobBus;
  config: ConfigCache;
  realtime: RealtimePort;
  media: MediaStore;
  payments: PaymentProvider;
  log: Logger;
  now: number;
  /** Signed-in account, or null */
  viewer: { id: string; tier: number; role?: "admin" | "moderator" } | null;
}

export function requireViewer(ctx: Ctx): NonNullable<Ctx["viewer"]> {
  if (!ctx.viewer) throw new AppError("unauthorized");
  return ctx.viewer;
}
