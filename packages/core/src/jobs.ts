/**
 * Background jobs. Producers depend only on JobBus, never on Queues directly,
 * so the transport can be swapped (e.g. a Durable Object queue) by changing one adapter.
 */
export type Job =
  | { type: "fanout.post"; postId: string; authorId: string; createdAt?: number; after?: string }
  | { type: "notify"; accountId: string; kind: string; actorId: string; subjectId: string }
  /** new_post notifications to the author's post subscribers (profile bell), one page per run */
  | { type: "notify.subscribers"; postId: string; authorId: string; after?: string }
  /** A push without an in-app notification (chat messages: subjectId is the conversation) */
  | { type: "push.send"; accountId: string; kind: string; actorId: string; subjectId: string }
  /** The summary push at the end of the account's quiet hours */
  | { type: "push.digest"; accountId: string }
  /** An announcement's Web Push, one page of subscribed accounts per run (after = last account id) */
  | { type: "announcement.push"; id: string; after?: string }
  /** A paid subscription: the inviter's reward if this account was referred */
  | { type: "referral.subscribed"; accountId: string }
  | { type: "media.transcode"; key: string; ownerId: string; target: "post" | "story" | "episode" | "chat"; refId: string }
  | { type: "media.image"; key: string; ownerId: string }
  /** R2 objects of removed content: exact keys, and prefixes (HLS output) to list and delete */
  | { type: "media.delete"; keys: string[]; prefixes: string[] }
  /**
   * Move an AI block's objects to where moderation_blocks.objects says they belong (quarantine, back to the public
   * bucket, or deleted). It reads the row, so jobs that run out of order end in the same place.
   */
  | { type: "media.hold"; blockId: string }
  /**
   * Drop edge-cached copies of objects that were quarantined or deleted (at most PURGE_MAX_URLS keys per job): public
   * media by its MEDIA_ORIGIN URL, episode objects by the web Worker's Cache API path (episodeCachePath)
   */
  /**
   * Rebuild or drop the public snapshot of a post or profile after a change (edit, takedown, restore, audience,
   * profile edit). `dropName` is a username the account left. Recomputed from D1, so out-of-order jobs end the same.
   */
  | { type: "public.lists"; scope: "featured" | "copy" | "announcements" | "topics" | "charts"; tag?: string }
  | { type: "public.refresh"; subject: "post" | "profile"; id: string; dropName?: string }
  | { type: "cache.purge"; media: string[]; episodes: string[] }
  /**
   * "episode" scans the episode's poster frame; "comment" is an episode comment; "answer" a Q&A answer ("<storyId>:<responderId>").
   * `ai: false`: a person's text that was not sampled gets the rule-based spam check only; unset is the full check (content our own models wrote).
   */
  | { type: "moderation.scan"; subject: "post" | "character" | "media" | "message" | "episode" | "comment" | "answer"; id: string; ai?: boolean }
  /** The AI check a first report asks for: it files a verdict beside the report and takes nothing down */
  | { type: "moderation.report_check"; subject: "post" | "story" | "comment" | "account" | "series" | "episode"; id: string }
  | { type: "character.reply"; characterId: string; conversationId: string; messageId: string }
  /**
   * A Character writes under a post: answering a reply to it or an @mention, or by itself in a proactive round
   * (`quote`: as a quote post instead of a comment)
   */
  | { type: "character.comment"; characterId: string; postId: string; reason?: "reply" | "mention" | "proactive"; quote?: boolean }
  | { type: "character.autopost"; characterId: string; kind: "post" | "story" }
  /** A new picture for a queued post (studio queue editor); nonce keeps each request's generation apart */
  | { type: "character.repicture"; characterId: string; postId: string; nonce: string }
  /** A reply or a post with @mentions was published: the Characters it concerns answer (characters.responders) */
  | { type: "character.engage"; postId: string }
  /** One proactive round of a Character: likes, a follow, a comment or quote (characters.roundFor) */
  | { type: "character.interact"; characterId: string }
  /** Texts a Character starts with people who chatted with it (characters.initiateTargets) */
  | { type: "character.initiate"; characterId: string }
  /** A video for an initiated message, polled until the provider is done; attempt counts the polls, points were charged */
  /** frameKey: the scanned picture the video starts from (absent on jobs queued before it existed) */
  /** generationId: the video answers a fan's asset request (chat_asset_generations) */
  | { type: "character.video"; characterId: string; userId: string; conversationId: string; videoId: string; points: number; attempt: number; frameKey?: string; generationId?: string }
  /** Pictures generated from the composer or a Character's look candidates (domain/creation); the requester paid at the start */
  | { type: "creation.image"; id: string }
  /** A composer video (domain/creation): attempt 0 makes the first frame and starts it, later attempts poll the provider */
  | { type: "creation.video"; id: string; attempt: number }
  /** A new photo or video of a Character for a fan's asset request that nothing in its library fit (chat.startAssetGeneration) */
  | { type: "chat.asset_generate"; id: string }
  /** Check on someone who talked about harming themselves (packages/harness safety/checkin.ts) */
  | { type: "character.checkin"; characterId: string; userId: string; conversationId: string }
  /** Learn from one exchange: the person's messages and the Character's reply to them */
  | { type: "memory.extract"; characterId: string; userId: string; conversationId: string; messageIds: string[]; replies: string[] }
  /** The relationships whose night is due (relationships.night_due), a page per run */
  | { type: "memory.night_scan" }
  /** One relationship's night: recap, story, dream and the notes sorted (packages/harness memory/night.ts) */
  | { type: "memory.night"; userId: string; characterId: string }
  /** The first text a night wrote, sent at `at` (ms); re-queued until then, since a queue delay is at most 12 hours */
  | { type: "character.first_text"; characterId: string; userId: string; conversationId: string; at: number }
  /** One-off backfill: relationships.conversation_id from the two account ids, a page per run (after = [user_id, character_id]) */
  | { type: "memory.conversation_backfill"; after?: [string, string] }
  | { type: "email.otp"; email: string; code: string; locale: string }
  /** Admin email about a generation-cost overrun (analytics.checkBudgets); cost and limit in USD cents */
  | { type: "email.staff_alert"; kind: "cost_total" | "cost_character"; day: string; cost: number; limit: number; character?: string }
  /** Give links found in content their short codes (domain/links.shorten); creatorId is the first author */
  | { type: "links.shorten"; urls: string[]; creatorId?: string }
  | { type: "search.index"; postId: string }
  /** One-off backfill: search.index for every active account, a page per run (after = accounts rowid) */
  | { type: "search.accounts_backfill"; after?: number }
  /** Copy the author's current privacy onto their posts (posts.author_private); re-enqueued while rows remain */
  | { type: "posts.privacy"; authorId: string }
  /** One-off backfill: posts.privacy for every private account, a page per run */
  | { type: "posts.privacy_backfill"; after?: string }
  | { type: "export.account"; accountId: string; exportId: string }
  | { type: "delete.account"; accountId: string }
  | { type: "payout.process"; payoutId: string }
  | { type: "order.refund"; orderId: string }
  /** Refund unlocks after a takedown: of one episode, or of the whole series when episodeIdx is null */
  | { type: "drama.refund"; seriesId: string; episodeIdx: number | null }
  /** The owner published an episode from the studio: series counts, last update and follower notifications */
  | { type: "drama.published"; episodeId: string }
  /** One-off backfill of series_grams (after migration content/0018), a page per run (after = series rowid) */
  | { type: "drama.search_backfill"; after?: number }
  /** Embed a post or series into the recommendation index, or drop its vector when it is no longer published */
  | { type: "recommend.index"; subject: "post" | "series"; id: string }
  /** An interaction that feeds the account's interest vector and author affinity (kept in its UserHub) */
  /** A "topic" subject (signal "interest") adds the embedding of the tag to the interest vector */
  | { type: "recommend.signal"; accountId: string; signal: RecommendSignal; subject: "post" | "series" | "account" | "topic"; id: string }
  /** The creator heat pool of a UTC month (YYYY-MM): computes the shares once, then pays a page and queues the rest */
  | { type: "creator.heat_pool"; month: string }
  /** A post the API accepted and showed through the author's UserHub (domain/posts publishAsync): store it, run its side effects */
  | { type: "posts.write"; actorId: string; post: Record<string, unknown> }
  /** A batch of posts the account saw on screen (POST /posts/views): view counts and the authors' heat */
  | { type: "posts.viewed"; accountId: string; ids: string[] };

/** not_interested is negative: it hides the item and lowers similar items and the author (recommend.applySignal). */
/** repost (reposts and quotes) only feeds the heat pool unless recommend.signals gives it a weight. */
export type RecommendSignal = "like" | "reply" | "bookmark" | "follow" | "visit" | "watched" | "repost" | "not_interested" | "interest";

export type JobType = Job["type"];

export interface JobBus {
  dispatch(job: Job, opts?: { delaySeconds?: number }): Promise<void>;
  dispatchMany(jobs: Job[]): Promise<void>;
}

/** Redeliveries of a failed job before it goes to the dead-letter queue (the jobs consumer's maxRetries) */
export const JOB_MAX_RETRIES = 5;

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
