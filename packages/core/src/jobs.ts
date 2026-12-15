/**
 * Background jobs. Producers depend only on JobBus, never on Queues directly,
 * so the transport can be swapped (e.g. a Durable Object queue) by changing one adapter.
 */
export type Job =
  | { type: "fanout.post"; postId: string; authorId: string; createdAt?: number; after?: string }
  | { type: "notify"; accountId: string; kind: string; actorId: string; subjectId: string }
  | { type: "media.transcode"; key: string; ownerId: string; target: "post" | "story" | "episode"; refId: string }
  | { type: "media.image"; key: string; ownerId: string }
  /** R2 objects of removed content: exact keys, and prefixes (HLS output) to list and delete */
  | { type: "media.delete"; keys: string[]; prefixes: string[] }
  | { type: "moderation.scan"; subject: "post" | "character" | "media" | "message"; id: string }
  | { type: "character.reply"; characterId: string; conversationId: string; messageId: string }
  | { type: "character.comment"; characterId: string; postId: string }
  | { type: "character.autopost"; characterId: string; kind: "post" | "story" }
  | { type: "email.otp"; email: string; code: string; locale: string }
  | { type: "search.index"; postId: string }
  | { type: "export.account"; accountId: string }
  | { type: "delete.account"; accountId: string }
  | { type: "payout.process"; payoutId: string }
  | { type: "order.refund"; orderId: string }
  /** Embed a post or series into the recommendation index, or drop its vector when it is no longer published */
  | { type: "recommend.index"; subject: "post" | "series"; id: string }
  /** An interaction that feeds the account's interest vector and author affinity (kept in its UserHub) */
  | { type: "recommend.signal"; accountId: string; signal: RecommendSignal; subject: "post" | "series" | "account"; id: string };

export type RecommendSignal = "like" | "reply" | "bookmark" | "follow" | "visit" | "watched";

export type JobType = Job["type"];

export interface JobBus {
  dispatch(job: Job, opts?: { delaySeconds?: number }): Promise<void>;
  dispatchMany(jobs: Job[]): Promise<void>;
}

/** Queues adapter; sendBatch accepts at most 100 messages */
export function queueJobBus(queue: Queue<Job>): JobBus {
  return {
    async dispatch(job, opts) {
      await queue.send(job, { contentType: "json", delaySeconds: opts?.delaySeconds });
    },
    async dispatchMany(jobs) {
      for (let i = 0; i < jobs.length; i += 100) {
        await queue.sendBatch(jobs.slice(i, i + 100).map((body) => ({ body, contentType: "json" as const })));
      }
    },
  };
}
