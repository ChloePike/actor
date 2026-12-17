import { BLUE_TIER, effectiveTier, type CostBudget, type DramaCategory, type DramaPriceBounds, type ModelPrice, type PayoutNetworks, type TierEntitlements } from "@app/contracts";
import type { ConfigSource } from "@app/core";
import { many, one, run, stmt, batch } from "@app/db";
import { HARNESS_DEFAULTS } from "@app/harness/config";
import { MODEL_CONFIG_DEFAULTS } from "@app/model/config";
import type { HeatWeights, TextFirstRate } from "@app/contracts";
import type { Ctx } from "../context.ts";

export interface InteractionLimits {
  /** Turns a Character takes in one thread, at most (spec: 3 to 5) */
  threadTurns: number;
  commentsPerDay: number;
  repliesPerDay: number;
  likesPerDay: number;
  followsPerDay: number;
  quotesPerDay: number;
  /** Initiated messages a Character sends per day, over everyone */
  dmsPerDay: number;
  imagesPerDay: number;
  videosPerDay: number;
  /** Chance of answering another Character's reply, raised to the power of the turns already taken in the thread */
  characterReplyChance: number;
}

export const INTERACTION_DEFAULTS: InteractionLimits = {
  threadTurns: 4,
  commentsPerDay: 6,
  repliesPerDay: 30,
  likesPerDay: 20,
  followsPerDay: 3,
  quotesPerDay: 1,
  dmsPerDay: 30,
  imagesPerDay: 6,
  videosPerDay: 1,
  characterReplyChance: 0.6,
};

export interface InitiateSettings {
  /** Hours between texts a Character starts, and since the person last wrote, by their frequency setting */
  gapHours: Record<TextFirstRate, number>;
  /** Only people who wrote in this many days */
  recentDays: number;
  /** People texted per run */
  perRun: number;
  /** Chances that the text comes with a picture, or a short video, when the Character has a look and points allow */
  imageChance: number;
  videoChance: number;
}

export const INITIATE_DEFAULTS: InitiateSettings = { gapHours: { low: 72, normal: 24, often: 8 }, recentDays: 14, perRun: 10, imageChance: 0.15, videoChance: 0.03 };

/**
 * Defaults for admin-tunable config. Values stored in D1 override them.
 * Numbers are reasonable placeholders; all are editable in the admin console and apply immediately.
 */
export const CONFIG_DEFAULTS = {
  /** US cents per point (display and payout conversion; payouts are in USD stablecoins) */
  "points.usd_cents_per_point": 1,
  /** Platform cut in percent per category; gold check accounts use gold_cuts. Per-account overrides: cut_overrides */
  "commerce.cuts": { tip: 20, message: 20, drama: 20 } as Record<string, number>,
  "commerce.gold_cuts": { tip: 10, message: 10, drama: 10 } as Record<string, number>,
  /** Top-up packs; points are frozen on the order at checkout */
  "points.packs": [
    { sku: "p500", points: 500, priceMinor: 499, currency: "USD" },
    { sku: "p1200", points: 1200, priceMinor: 999, currency: "USD" },
    { sku: "p6500", points: 6500, priceMinor: 4999, currency: "USD" },
  ],
  /** Bounds on creator drama pricing, in points (DramaPriceBounds); maxFreeEpisodes null = no limit */
  "drama.pricing_bounds": { episodePrice: { min: 5, max: 200 }, seriesPrice: { min: 100, max: 1200 }, maxFreeEpisodes: null } satisfies DramaPriceBounds,
  /** Payout fee, percent of the amount (per-account overrides: cut_overrides "payout") */
  "payout.fee_pct": 0,
  /**
   * Stablecoin payout networks by id (PayoutNetwork): tokens paid there, smallest payout in points, a flat network fee
   * in USD cents and the explorer link for a transaction hash. Removing a network stops new payout methods on it.
   */
  "payout.crypto.networks": {
    ethereum: { name: "Ethereum", family: "evm", tokens: ["USDC", "USDT"], minPoints: 20_000, feeMinor: 500, explorer: "https://etherscan.io/tx/{tx}" },
    base: { name: "Base", family: "evm", tokens: ["USDC"], minPoints: 5000, feeMinor: 10, explorer: "https://basescan.org/tx/{tx}" },
    arbitrum: { name: "Arbitrum One", family: "evm", tokens: ["USDC", "USDT"], minPoints: 5000, feeMinor: 20, explorer: "https://arbiscan.io/tx/{tx}" },
    polygon: { name: "Polygon", family: "evm", tokens: ["USDC", "USDT"], minPoints: 5000, feeMinor: 10, explorer: "https://polygonscan.com/tx/{tx}" },
    bsc: { name: "BNB Smart Chain", family: "evm", tokens: ["USDC", "USDT"], minPoints: 5000, feeMinor: 20, explorer: "https://bscscan.com/tx/{tx}" },
    tron: { name: "Tron", family: "tron", tokens: ["USDT"], minPoints: 5000, feeMinor: 200, explorer: "https://tronscan.org/#/transaction/{tx}" },
    solana: { name: "Solana", family: "solana", tokens: ["USDC", "USDT"], minPoints: 5000, feeMinor: 10, explorer: "https://solscan.io/tx/{tx}" },
  } as PayoutNetworks,
  /**
   * Days an earnings credit is held before it can be withdrawn (refund and dispute window): hold_days for established
   * payees, new_hold_days for a payee (a Character's owner) younger than new_account_days or never paid out yet.
   * Stablecoin payouts cannot be reversed.
   */
  "payout.hold_days": 14,
  "payout.new_hold_days": 30,
  "payout.new_account_days": 90,
  /** Hours before a changed payout address can be used */
  "payout.address_change_hold_hours": 48,
  /** Smallest payout in points on any network (each network's own minimum still applies); 0 = network minimums only */
  "payout.min_points": 0,
  /** Business days a payout request may wait for review before staff are alerted (staff inbox, area payouts) */
  "payout.review_days": 3,
  /**
   * Entitlements per tier, from the functional spec: 0 not subscribed / 1 Basic / 2 Blue.
   * chatPerDay null = unlimited. Gold check accounts get Blue entitlements (see BLUE_TIER).
   */
  "tiers": {
    "0": { characterSlots: 1, storiesPerDay: 1, autoPostsPerDay: 1, autoStory: false, proactiveComments: false, chatPerDay: 50, monthlyPoints: 50, editContent: false, priority: false, monetization: false, blueCheck: false },
    "1": { characterSlots: 3, storiesPerDay: 5, autoPostsPerDay: 3, autoStory: false, proactiveComments: false, chatPerDay: 300, monthlyPoints: 300, editContent: true, priority: false, monetization: false, blueCheck: false },
    "2": { characterSlots: 10, storiesPerDay: 20, autoPostsPerDay: 10, autoStory: true, proactiveComments: true, chatPerDay: null, monthlyPoints: 1000, editContent: true, priority: true, monetization: true, blueCheck: true },
  } satisfies Record<string, TierEntitlements>,
  /** Price of an extra Character slot: per 30 days in points (renewed from the balance), or once in money for good */
  "character.extra_slot_points": 200,
  "character.permanent_slot_price": { priceMinor: 999, currency: "USD" },
  /** Characters beyond the owner's slots (after a membership or extra slot ends): "pause" them, or "keep" them running */
  "character.slot_overflow": "pause" as "pause" | "keep",
  /** Daily caps and loop guards of Character auto-interaction (characters/interact.ts) */
  "character.interaction": INTERACTION_DEFAULTS,
  /** Messages Characters start (characters.initiateTargets) */
  "character.initiate": INITIATE_DEFAULTS,
  /**
   * Points the owner pays per generated picture or video; with too few points the Character goes without. A fan who
   * asks for a new one in a chat pays it instead (plus `chat.asset_points`).
   */
  "character.generation_points": { image: 10, video: 150 },
  /** Chance that an auto-post comes with a generated picture (only for a Character with a look) */
  "character.post_image_chance": 0.25,
  /** Generated videos: requested length (clamped to the video model's range) and resolution */
  "character.video": { seconds: 5, resolution: "720p" },
  /** Boost: price per 1000 promoted impressions, smallest budget, longest run, whether NSFW posts may be boosted */
  "boost.points_per_1000": 200,
  "boost.min_points": 100,
  "boost.max_points": 50_000,
  "boost.max_days": 7,
  "boost.allow_nsfw": false,
  /** Upper end of the impressions estimate on the boost form, as a multiple of the bought impressions */
  /** Place search in the composer: "photon" (OpenStreetMap search by komoot) or "off" (a typed label only) */
  "geo.provider": "off" as string,
  /**
   * Referrals: points to both sides when the invitee signs up, and to the inviter on the invitee's first paid
   * subscription. Abuse guards: rewarded sign-ups per inviter per 30 days, and per sign-up network per day.
   */
  "invite.signup_points": 100,
  "invite.subscribe_points": 300,
  "invite.monthly_cap": 20,
  "invite.per_ip_daily": 3,
  /** Per-action limits per account (moderation/limits.ts); max 0 turns a limit off */
  "antispam.limits": {
    post: { max: 30, minutes: 60 },
    reply: { max: 120, minutes: 60 },
    comment: { max: 120, minutes: 60 },
    message: { max: 300, minutes: 60 },
    follow: { max: 200, minutes: 60 },
    ai_copy: { max: 30, minutes: 60 },
    geo_search: { max: 120, minutes: 60 },
    // POST /posts/views batches: the web app sends one at most every 30 s, plus one when the page is hidden
    post_views: { max: 240, minutes: 60 },
  } as Record<string, { max: number; minutes: number }>,
  /** Share of each limit a rate-limited account keeps, and the default length of a rate limit */
  "antispam.restricted_factor": 0.1,
  "antispam.restrict_hours": 24,
  /** Days after a takedown or penalty during which the affected account can appeal it */
  "moderation.appeal_days": 180,
  /** Days objects of an AI block stay in quarantine for review; then they are deleted unless an open appeal needs them */
  "moderation.quarantine_days": 30,
  /**
   * AI checks of what people publish (posts, replies, Stories, comments, Q&A answers, chat images, avatars, Character
   * profiles) are spot checks: the share of items checked (0..1), and a separate share for accounts younger than
   * `new_account_days`. 0 = never. Reports can start a check too (`check_on_report`), which only informs staff.
   * Content our own models generate is always checked.
   */
  "moderation.sample_rate": 0,
  "moderation.sample_rate_new": 0,
  "moderation.new_account_days": 7,
  "moderation.check_on_report": true,
  /**
   * Image spam scan: a cheap vision model reads the text in each image people upload (and whether it shows a QR
   * code); the text goes through antispam.text and a QR code counts as a link. `exempt`: account ids left out. `batch`: pictures per model call (the shared prompt
   * comes first, so the provider can cache it); queued pictures are read by the minute cron.
   */
  "antispam.image_scan": { enabled: true, exempt: [] as string[], batch: 8 },
  /** Spam blocks within a day that rate-limit the account automatically; 0 = never */
  "antispam.auto_restrict_after": 3,
  /**
   * Spam and ad text check (moderation/spam.ts), rule-based and always on for people's texts. contactWeight: score of
   * a phone number, an e-mail address or a contact handle ("add me on ..."); `handles` are the apps and phrases that
   * make a mention count (the shipped list, with its Chinese phrases, is harness data/spam-contacts.json).
   */
  "antispam.text": {
    maxLinks: 2,
    contactWeight: 1,
    handles: [] as string[],
    domains: [] as string[],
    terms: ["buy followers", "free followers", "click the link in my bio", "dm me for promo", "guaranteed profit", "crypto giveaway", "whatsapp me", "telegram me"] as string[],
    termWeight: 0.5,
    maxRepeat: 0.5,
    threshold: 1,
  },
  /** Links in user content: true = every /l/<code> click first shows a "you are leaving" page with the target domain */
  "links.interstitial": false,
  /** During quiet hours: true = one summary push when the window ends, false = drop the pushes */
  "push.quiet_digest": true,
  /** Creator program requirements (functional spec "Creator program") */
  "creator.min_followers": 1000,
  "creator.min_posts_30d": 10,
  "creator.clean_days": 90,
  "creator.reapply_days": 30,
  "creator.agreement_version": "2026-12-15",
  /**
   * Creator heat pool (boards AdminPayRates, CreatorProgram): on the 1st (UTC) share × the previous month's platform
   * fees in points is paid to eligible creators and their Characters by heat score. gold_share is the gold check
   * rate; a gold account's score is weighted by gold_share / share. The pool stays within [min_points, max_points]
   * and never above the fees unless min_points says so; accounts below min_score get nothing.
   */
  "creator.heat_pool.enabled": true,
  "creator.heat_pool.share": 0.45,
  "creator.heat_pool.gold_share": 0.45,
  "creator.heat_pool.min_points": 0,
  "creator.heat_pool.max_points": 200_000,
  "creator.heat_pool.min_score": 100,
  /** Points of score per distinct person; acting beats passive watching, following counts most, five viewers make one like */
  "creator.heat_pool.weights": { like: 1, bookmark: 2, reply: 3, repost: 4, follow: 5, watch: 1, view: 0.2 } as HeatWeights,
  /** Recent posts from this many random creator-program members join the "For you" candidates (creator pool) */
  "recommend.creator_authors": 30,
  /** Minimum ages for sign-up and for NSFW */
  "age.min_signup": 18,
  "age.min_nsfw": 18,
  /** Days between username changes (the first one, at sign-up, is free) */
  "account.username_change_days": 30,
  /** Undo period of an account deletion: signing in within it restores the account */
  "account.delete_undo_days": 30,
  /**
   * Operator details filled into the legal documents (packages/i18n/src/legal); empty until the operator sets them,
   * shown as [name] in the documents. effective_date is free text, written as it should appear.
   */
  "legal.service_name": "",
  "legal.company": "",
  "legal.address": "",
  "legal.jurisdiction": "",
  "legal.contact_email": "",
  "legal.effective_date": "",
  /** Story lifetime in hours */
  "story.ttl_hours": 24,
  /** Longest Story video; enforced at creation and again after transcoding, when the real duration is known */
  "story.max_video_seconds": 60,
  /** Story sound uploads (audio): largest file and longest track. A Story plays at most its own length of it. */
  /** Every staff member needs a second factor (authenticator app or passkey) to sign in to the admin console */
  "staff.require_2fa": true as boolean,
  "sound.max_bytes": 10 * 1024 * 1024,
  "sound.max_seconds": 600,
  /** Accounts with this many followers are read on demand by followers instead of fanned out on write */
  "feed.fan_in_followers": 10_000,
  /**
   * AI moderation block thresholds: a label blocks when its score reaches the threshold; labels not listed never
   * block. NSFW ("sexual") is allowed by the spec and flagged by the publisher, so it is absent. Text verdicts carry
   * no score and count as 1.
   */
  "moderation.thresholds": {
    child_sexual_exploitation: 0.3,
    real_person_sexual: 0.6,
    sex_crimes: 0.6,
    violent_crimes: 0.8,
    indiscriminate_weapons: 0.8,
    hate: 0.8,
    spam: 0.8,
  } as Record<string, number>,
  /** How long after sending a chat message can be unsent */
  "chat.unsend_minutes": 1440,
  /** Chats an account can pin to the top of its inbox */
  "chat.max_pins": 5,
  /** Group size, and how many of the members may be Characters (each one may answer, so this bounds model cost) */
  "chat.group_max_members": 50,
  "chat.group_max_characters": 5,
  /** Characters that answer one message in a group when several are @-mentioned */
  "chat.group_mention_replies": 3,
  /**
   * Points per asset a Character sends on request (photo, video), paid like a paid message: to the Character minus the
   * cut when its owner is in the creator program, else kept by the platform. 0 = free
   */
  "chat.asset_points": { image: 3, video: 60 },
  /** Nothing in the library fits a request: a new photo or video is generated; the fan pays its generation plus the price */
  "chat.asset_generate": true,
  /** Library photos and videos cost chat.asset_points; off = reused assets are free (generated ones are still charged) */
  "chat.asset_reuse_paid": true,
  /** Highest prices an account may set for paid messages */
  "chat.price_caps": { start: 5000, perMessage: 200 },
  /** "Free for accounts I follow" on paid messages, for accounts that never saved their pricing */
  "chat.exempt_followed_default": true,
  /** Paid messages count toward the daily Character chat cap (tiers chatPerDay) */
  "chat.paid_counts_toward_cap": false,
  /** Points per picture generated from the composer (domain/creation), paid by the person who asks */
  "creation.image_points": 3,
  /** Points per video generated from the composer, and its length and resolution (clamped to the video route's range) */
  "creation.video_points": 60,
  "creation.video": { seconds: 5, resolution: "720p" },
  /** Chance per 10-minute slot that a proactive Character runs a round of likes, follows and comments (0-1) */
  "character.proactive_comment_rate": 0.15,
  /** Model routing per purpose, the OpenAI-compatible endpoint and timeouts (packages/model/README.md) */
  ...MODEL_CONFIG_DEFAULTS,
  /** Character replies and memory (packages/harness/README.md); each section is merged over its defaults */
  "ai.stages": HARNESS_DEFAULTS.stages,
  "ai.harness": HARNESS_DEFAULTS.harness,
  "ai.quiet_hours": HARNESS_DEFAULTS.quietHours,
  "ai.late_night": HARNESS_DEFAULTS.lateNight,
  "ai.pacing": HARNESS_DEFAULTS.pacing,
  "ai.safety": HARNESS_DEFAULTS.safety,
  "memory.settings": HARNESS_DEFAULTS.memory,
  /** Time zone for the local day and clock of an account that has none set (accounts.time_zone) */
  "ai.default_timezone": "UTC",
  /** Recommendation ranking weights; each feature is scaled to 0..1 (see recommend/README.md) */
  "recommend.weights": { similarity: 3, affinity: 2, follow: 1.5, freshness: 1, engagement: 1.5, trending: 1, priority: 0.5, language: 0.5, explore: 1, avoid: 4, creator: 0.5, topic: 1, character: 2 },
  /** Signal weights added to the interest vector and to the author's affinity per interaction (interest: a topic picked in onboarding) */
  "recommend.signals": { like: 1, reply: 2, bookmark: 1.5, follow: 3, visit: 0.5, watched: 2, repost: 0, not_interested: 3, interest: 3 },
  /** Items at least this similar to what the viewer marked "not interested" are ranked lower (weights.avoid) */
  "recommend.avoid_similarity": 0.6,
  /** Each further item from the same author in one list is multiplied by this; and capped per list */
  "recommend.author_penalty": 0.5,
  "recommend.max_per_author": 3,
  /** Ranked list length per refill, and how long a first page reuses it */
  "recommend.list_size": 100,
  "recommend.cache_minutes": 5,
  /** Served items are not recommended again for this long */
  "recommend.seen_hours": 72,
  /** Candidates per source */
  "recommend.vector_top_k": 100,
  "recommend.affinity_authors": 30,
  "recommend.trending_candidates": 100,
  "recommend.explore_count": 5,
  /** Posts older than this are not candidates (the drama feed has no age limit) */
  "recommend.max_age_days": 7,
  "recommend.freshness_half_life_hours": 24,
  "recommend.interest_half_life_days": 30,
  "recommend.affinity_half_life_days": 21,
  /** Views added to the denominator of the engagement rate, so a post with few views cannot top it by luck */
  "recommend.engagement_prior": 50,
  /** One promoted (boosted) slot per this many items in the home feed; 0 turns promoted slots off */
  "recommend.promoted_every": 8,
  /** Explore Character charts (most followed, rising): fewest followers to be listed, and whether NSFW accounts are */
  "charts.min_followers": 0,
  "charts.allow_nsfw": true,
  /** Switches; the public ones are also in /config (see FeatureFlags in contracts) */
  "features": { signupOpen: true, paidMessages: true, characterComments: true, autopost: true, textFirst: true, groupSpeak: true, boost: true, nsfwGeneration: true },
  /**
   * Model unit prices in USD (per million tokens, or per call for calls that report no tokens), keyed by model id.
   * Hyperouter reports each call's cost itself, which wins over these; they cover Workers AI and providers that don't.
   */
  "ai.prices": {
    "@cf/baai/bge-m3": { perCall: 0.00001 },
  } as Record<string, ModelPrice>,
  /** Daily generation budgets in USD; staff are emailed once a day when one is exceeded. 0 turns a check off */
  "ai.budget": { dailyUsd: 100, perCharacterDailyUsd: 4 } satisfies CostBudget,
  /** Drama shelf categories (key and a name per locale); series are assigned in the admin console */
  "drama.categories": [] as DramaCategory[],
} as const;

export type ConfigKey = keyof typeof CONFIG_DEFAULTS;
export type { TierEntitlements };
export { BLUE_TIER, effectiveTier };

/**
 * Entitlements of an account's current tier, read from D1 rather than the access token, for callers that
 * have no token (Durable Objects) or must not act on a tier that changed since the token was issued.
 */
export async function entitlementsOf(ctx: Ctx, accountId: string): Promise<TierEntitlements | null> {
  const [a, tiers] = await Promise.all([
    one<{ tier: number; verified: string | null }>(ctx.db.get("core"), "SELECT tier, verified FROM accounts WHERE id = ?", accountId),
    ctx.config.get<Record<string, TierEntitlements>>("tiers", {}),
  ]);
  return tiers[String(effectiveTier(a?.tier ?? 0, a?.verified ?? null))] ?? null;
}

export function d1ConfigSource(db: D1Database | D1DatabaseSession): ConfigSource {
  return {
    async version() {
      const r = await one<{ version: number }>(db, "SELECT version FROM config_version WHERE id = 1");
      return r?.version ?? 0;
    },
    async loadAll() {
      const rows = await many<{ key: string; value: string }>(db, "SELECT key, value FROM config");
      const out: Record<string, unknown> = { ...CONFIG_DEFAULTS };
      for (const r of rows) {
        try {
          out[r.key] = JSON.parse(r.value);
        } catch {
          out[r.key] = r.value;
        }
      }
      return out;
    },
  };
}

/** Admin config write: value + version bump in one atomic batch. Returns the new version. */
export async function setConfig(db: D1Database | D1DatabaseSession, key: string, value: unknown, actorId: string, now: number): Promise<number> {
  await batch(db, [
    stmt(db, "INSERT INTO config (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by", key, JSON.stringify(value), now, actorId),
    stmt(db, "UPDATE config_version SET version = version + 1 WHERE id = 1"),
  ]);
  const r = await one<{ version: number }>(db, "SELECT version FROM config_version WHERE id = 1");
  return r?.version ?? 0;
}

export async function deleteConfig(db: D1Database | D1DatabaseSession, key: string): Promise<void> {
  await run(db, "DELETE FROM config WHERE key = ?", key);
  await run(db, "UPDATE config_version SET version = version + 1 WHERE id = 1");
}
