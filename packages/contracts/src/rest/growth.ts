/** Boost, creator program and analytics, platform cuts, referrals, Web Push, quiet hours, account penalties. */
import * as v from "valibot";
import type { AccountSummary } from "./common.ts";
import type { CreatorStatus, HoldView, PayoutNetworkView } from "./commerce.ts";
import type { PostView } from "./content.ts";

const Int = v.pipe(v.number(), v.integer());

// ---------- Boost ----------

/** What a boost is for; its results lead with the matching metric (views, new followers, new chats) */
export const BOOST_GOALS = ["views", "followers", "chats"] as const;
export type BoostGoal = (typeof BOOST_GOALS)[number];
export const CreateBoost = v.object({
  postId: v.pipe(v.string(), v.minLength(1)),
  points: v.pipe(Int, v.minValue(1)),
  days: v.pipe(Int, v.minValue(1), v.maxValue(30)),
  goal: v.optional(v.picklist(BOOST_GOALS), "views"),
});
export interface BoostSettings {
  pointsPer1000: number;
  minPoints: number;
  maxPoints: number;
  maxDays: number;
}

export type BoostStatus = "active" | "completed" | "canceled";
export interface BoostSummary {
  id: string;
  postId: string;
  budget: number;
  impressions: number;
  served: number;
  /** Points used so far (budget pro rata to served impressions); final once the boost has ended */
  spent: number;
  status: BoostStatus;
  goal: BoostGoal;
  endsAt: number;
  endedAt: number | null;
  createdAt: number;
}
export interface BoostView extends BoostSummary {
  post: PostView | null;
  /**
   * Changes since the boost started: the author's followers, the post's counters, and new one-to-one chats someone
   * started with the author while it ran
   */
  results: { followers: number; likes: number; replies: number; reposts: number; views: number; chats: number };
  daily: Array<{ day: string; impressions: number }>;
}
export interface AdminBoostRow extends BoostSummary {
  account: AccountSummary | null;
  /** null once the post is gone */
  post: { text: string; thumb: string | null } | null;
}
/** Boosts page header: running boosts and today's (UTC) promoted impressions and points used */
export interface BoostStats { active: number; servedToday: number; spentToday: number; pointsPer1000: number }

// ---------- Creator program ----------

export type CreatorCheckKey = "tier" | "followers" | "posts" | "clean";
export interface CreatorCheck { key: CreatorCheckKey; ok: boolean; value: number; required: number }
export interface CreatorView {
  status: CreatorStatus;
  checks: CreatorCheck[];
  eligible: boolean;
  /** After a rejection: when a new application is accepted */
  reapplyAt: number | null;
  /** The agreement version an application must accept */
  agreement: string;
  /** When the current application was sent */
  appliedAt: number | null;
  decidedAt: number | null;
  /** The latest takedown or restriction that fails the clean check: a decision of /me/decisions/:id */
  strikeId: string | null;
  /** The account and its Characters with a message price set */
  pricedAccounts: number;
}
/**
 * GET /me/creator/rates: what applies to the viewer now. cuts are the effective platform cuts per category, with
 * where each comes from; payoutFeePct is the payout fee; networks the payout networks with minimum and network fee.
 */
export interface CreatorRates {
  cuts: Record<"tip" | "message" | "drama", { pct: number; source: "default" | "gold" | "override" }>;
  gold: boolean;
  payoutFeePct: number;
  payoutFeeOverride: boolean;
  hold: HoldView;
  networks: PayoutNetworkView[];
  /** Heat pool: the share of the platform's fees paid out monthly by heat score, for normal and gold accounts; null while off */
  heatPool: { share: number; goldShare: number } | null;
}
export const ApplyCreator = v.object({ agreement: v.pipe(v.string(), v.minLength(1), v.maxLength(40)) });

export const ANALYTICS_RANGES = [7, 30, 90] as const;
export interface CreatorAnalytics {
  days: number;
  /** The account the numbers are for (the header names it, for a Character) */
  displayName: string;
  followers: { total: number; gained: number };
  interactions: { likes: number; replies: number; reposts: number };
  /** Earnings in points by source; null outside the creator program */
  revenue: { tips: number; messages: number; drama: number; heatPool: number } | null;
  /** Points the account spent (generation, boosts, paid messages, unlocks); for a Character, also what its owner spent
   * generating its pictures and videos */
  spent: number;
  /** People who chatted with a Character in the range; null for a person's own account */
  chats: number | null;
  /** Of those, the ones who paid for a message or a photo in the range; null for a person's own account */
  paidChats: number | null;
  /**
   * What the owner spent generating a Character's media in the range (points): pictures for its posts and Stories,
   * and pictures and videos in chats, where `reused` counts library photos sent instead of new ones. Null for a
   * person's own account.
   */
  generation: { posts: { items: number; points: number }; chat: { items: number; points: number; reused: number }; points: number } | null;
  /** New followers, and likes + replies + reposts on posts published that day, per UTC day with any, oldest first */
  daily: Array<{ day: string; followers: number; interactions: number }>;
  /** thumb: the first picture, or a video's poster */
  topPosts: Array<{ id: string; text: string; views: number; likes: number; thumb: string | null }>;
}

// ---------- Cuts ----------

export const CUT_CATEGORIES = ["tip", "message", "drama", "payout"] as const;
export type CutCategory = (typeof CUT_CATEGORIES)[number];
/** expiresAt: when the override stops applying (null = until removed) */
export interface CutOverrideView { accountId: string; category: CutCategory; pct: number; note: string | null; updatedBy: string; updatedAt: number; expiresAt: number | null }
/** pct null removes the override */
export const SetCutOverride = v.object({
  category: v.picklist(CUT_CATEGORIES),
  pct: v.nullable(v.pipe(v.number(), v.minValue(0), v.maxValue(100))),
  note: v.optional(v.pipe(v.string(), v.maxLength(200))),
  expiresAt: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0)))),
});

// ---------- Referrals ----------

export type ReferralStatus = "joined" | "subscribed" | "capped";
/** GET /admin/referrals/stats: this UTC month's invited sign-ups, how many subscribed, how many paid no reward (capped), and reward points paid */
export interface ReferralStats { joined: number; subscribed: number; capped: number; rewardPoints: number }
export interface ReferralView { account: AccountSummary | null; status: ReferralStatus; points: number; createdAt: number }
export interface InviteView {
  code: string;
  signupPoints: number;
  subscribePoints: number;
  invited: number;
  earned: number;
  items: ReferralView[];
  next: string | null;
}

// ---------- Push and quiet hours ----------

export const PushSubscribe = v.object({
  endpoint: v.pipe(v.string(), v.url(), v.startsWith("https://"), v.maxLength(1000)),
  keys: v.object({ p256dh: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{80,100}$/)), auth: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{16,30}$/)) }),
});
export const PushUnsubscribe = v.object({ endpoint: v.pipe(v.string(), v.maxLength(1000)) });

const MinuteOfDay = v.pipe(Int, v.minValue(0), v.maxValue(1439));
export const QuietHours = v.object({ enabled: v.boolean(), start: MinuteOfDay, end: MinuteOfDay });
export type QuietHours = v.InferOutput<typeof QuietHours>;
/** timeZone: the account's zone the window is read in (null = the platform default) */
export interface QuietHoursView extends QuietHours { timeZone: string | null }

// ---------- Penalties ----------

export type PenaltyKind = "warn" | "restrict" | "suspend" | "lift" | "takedown";
/** Decisions the affected account can appeal (a lift is not a decision against it) */
export const APPEALABLE_KINDS = ["warn", "restrict", "suspend", "takedown"] as const satisfies readonly PenaltyKind[];
export type AppealStatus = "open" | "upheld" | "reversed";
export interface AppealSummary { id: string; status: AppealStatus; text: string; note: string | null; createdAt: number; decidedAt: number | null }
/**
 * A decision on an account, with its statement of reasons: `reason` is a REPORT_REASONS code or an AI label,
 * `automated` is true for the AI check and automatic rules (no staff member decided).
 */
export interface PenaltyView {
  id: string;
  /** The account the decision is about: the viewer's own, or a Character the viewer owns */
  accountId: string;
  kind: PenaltyKind;
  reason: string;
  note: string | null;
  until: number | null;
  createdAt: number;
  automated: boolean;
  /** Takedowns: the kind and id of what was taken down (null on records from before appeals) */
  subject: string | null;
  subjectId: string | null;
  /** An appeal reversed it */
  reversed: boolean;
  /** Last moment an appeal can be filed; null when the decision cannot be appealed */
  appealUntil: number | null;
  appeal: AppealSummary | null;
}
export interface AccountStanding { restrictedUntil: number | null; items: PenaltyView[] }
/** The statement of reasons shown with a decision's notification (NotificationView.decision) */
export interface DecisionSummary { reason: string; automated: boolean; appealable: boolean }
/** POST /me/decisions/:id/appeal */
export const FileAppeal = v.object({ text: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(1000)) });
/** Staff penalty: a warning, a rate limit for `hours`, or lifting an active rate limit */
export const ApplyPenalty = v.object({
  kind: v.picklist(["warn", "restrict", "lift"]),
  reason: v.pipe(v.string(), v.minLength(1), v.maxLength(40)),
  note: v.optional(v.pipe(v.string(), v.maxLength(500))),
  hours: v.optional(v.pipe(Int, v.minValue(1), v.maxValue(24 * 365))),
});

// ---------- Creator heat pool ----------

/**
 * What counts toward a month's heat score: distinct people per kind (watch = finished an episode of one's series;
 * view = saw one of the account's posts on screen, POST /posts/views)
 */
export const HEAT_KINDS = ["like", "bookmark", "reply", "repost", "follow", "watch", "view"] as const;
export type HeatKind = (typeof HEAT_KINDS)[number];
export type HeatWeights = Record<HeatKind, number>;
export type HeatPoolStatus = "running" | "done" | "failed";
/** UTC month, YYYY-MM */
export const HeatMonth = v.pipe(v.string(), v.regex(/^\d{4}-(0[1-9]|1[0-2])$/));
/** One month's heat pool run (admin console). revenue = the pool's input in points (platform fees); pool = what is shared out */
export interface HeatPoolRunView {
  month: string;
  status: HeatPoolStatus;
  revenue: number;
  share: number;
  goldShare: number;
  pool: number;
  totalScore: number;
  recipients: number;
  paid: number;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}
export interface HeatPoolAllocationView {
  account: { id: string; username: string | null };
  counts: Partial<Record<HeatKind, number>>;
  /** Weighted score before the gold multiplier */
  score: number;
  weight: number;
  points: number;
  paidAt: number | null;
}
/** A heat_pool_paid notification's subject is "<month>:<points>"; its text takes both */
export function heatPoolNotice(subjectId: string): { month: string; n: number } {
  const [month = "", n = "0"] = subjectId.split(":");
  return { month, n: Number(n) || 0 };
}
