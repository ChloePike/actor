import * as v from "valibot";
import { USERNAME_RE } from "./common.ts";
import type { SeriesCard } from "./drama.ts";
import type { AccountCard } from "./explore.ts";
import type { PostView } from "./content.ts";
import { STAFF_ROLES, type StaffArea, type StaffRole } from "./admin.ts";

// Admin console modules beyond accounts, moderation and orders: dashboard, Characters, content, settlement, models
// and costs, system. All days are UTC calendar days written "YYYY-MM-DD".

const Day = v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/));

// ---------- Dashboard ----------

export const DashboardQuery = v.object({
  from: Day,
  to: Day,
});

/**
 * One UTC day of the dashboard. Money is in USD cents: orders are in their own currency, so only USD orders count
 * toward revenue (the console notes other currencies apart); point amounts are converted with points.usd_cents_per_point.
 */
export interface DashboardDay {
  day: string;
  signups: number;
  dau: number;
  /** Distinct active accounts over the 7 days ending this day */
  wau: number;
  /** Share of this day's human sign-ups active the next day / 7 days later; null until that day has passed */
  retainedD1: number | null;
  retainedD7: number | null;
  /** character counts all of a Character's items; operator is the part an owner or manager wrote as it */
  posts: { human: number; character: number; operator: number };
  replies: { human: number; character: number; operator: number };
  stories: { human: number; character: number; operator: number };
  episodes: number;
  messages: { human: number; character: number };
  revenue: { subscriptions: number; points: number; cuts: number; boost: number };
  /** Paid orders in other currencies, which revenue leaves out */
  otherCurrencyOrders: number;
  /** Points moved per ledger reason (credits positive, debits negative) */
  points: Record<string, number>;
  /** Generation cost, USD cents */
  cost: number;
}

export interface DashboardView {
  days: DashboardDay[];
  alerts: CostAlertView[];
}

/** CSV exports: stats_daily rows, model usage per day/purpose/model, generation cost per day and Character */
export const EXPORT_TABLES = ["stats", "model_usage", "character_cost"] as const;
export type ExportTable = (typeof EXPORT_TABLES)[number];
export const DashboardExportQuery = v.object({
  table: v.picklist(EXPORT_TABLES),
  from: Day,
  to: Day,
});

// ---------- Accounts: tier, points, reserved usernames ----------

/** Complimentary membership: tier 1 or 2 for `days` days, or tier 0 to end every running period now. */
export const AdminSetTier = v.object({
  tier: v.picklist([0, 1, 2]),
  days: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(3660))),
  note: v.optional(v.pipe(v.string(), v.maxLength(500))),
});

/** Positive grants, negative revokes (never below zero). The idempotency key comes from the request header. */
export const AdminGrantPoints = v.object({
  points: v.pipe(v.number(), v.integer(), v.minValue(-1_000_000), v.maxValue(1_000_000), v.check((n) => n !== 0, "zero")),
  note: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
});

/** Reserved names follow the username rules, so any name a person could pick can be reserved. */
export const ReserveUsername = v.object({
  name: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.regex(USERNAME_RE)),
  note: v.optional(v.pipe(v.string(), v.maxLength(200))),
});

export interface ReservedUsernameView { name: string; note: string | null; createdBy: string; createdAt: number }

// ---------- Characters ----------

export const AdminCharacterQuery = v.object({
  q: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64))),
  filter: v.optional(v.picklist(["all", "official", "user", "paused", "over_budget"]), "all"),
  cursor: v.optional(v.string()),
});

export interface AdminCharacterRow {
  id: string;
  username: string | null;
  displayName: string;
  owner: { id: string; username: string | null } | null;
  followers: number;
  official: boolean;
  /** Auto-posts per day from its schedule; 0 = off */
  postsPerDay: number;
  publishMode: "self" | "agency";
  pausedAt: number | null;
  status: "active" | "suspended" | "pending" | "deleting" | "deleted";
  /** Generation cost today, USD cents */
  costToday: number;
  overBudget: boolean;
  createdAt: number;
}

export const SetPaused = v.object({ paused: v.boolean() });
export const SetOfficial = v.object({ official: v.boolean() });

/** Staff create official Characters owned by their own account; reserved names are allowed here. */
export const CreateOfficialCharacter = v.object({
  username: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.regex(USERNAME_RE)),
  displayName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50)),
  bio: v.optional(v.pipe(v.string(), v.maxLength(300)), ""),
  persona: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000)),
  greeting: v.optional(v.pipe(v.string(), v.maxLength(500)), ""),
  nsfw: v.optional(v.boolean(), false),
});

// ---------- Content ----------

/** "short": posts that are Shorts (staff remove and restore them as posts); "post" leaves them out */
export const ADMIN_CONTENT_KINDS = ["post", "short", "story", "series"] as const;
export type AdminContentKind = (typeof ADMIN_CONTENT_KINDS)[number];

export const AdminContentQuery = v.object({
  kind: v.optional(v.picklist(ADMIN_CONTENT_KINDS), "post"),
  /** Free text (posts: full-text; series: title), "@username" for an author, or an exact id */
  q: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(100)), ""),
  filter: v.optional(v.picklist(["all", "nsfw", "removed"]), "all"),
  cursor: v.optional(v.string()),
});

export interface AdminContentRow {
  kind: AdminContentKind;
  id: string;
  author: { id: string; username: string | null } | null;
  /** Post text, series title; empty for Stories */
  text: string;
  mediaUrl: string | null;
  nsfw: boolean;
  removed: boolean;
  views: number;
  createdAt: number;
}

/** notify: tell the author the mark was added (a report of unmarked NSFW content) */
export const SetNsfw = v.object({ nsfw: v.boolean(), notify: v.optional(v.boolean()) });

export const FEATURED_PLACEMENTS = ["home", "explore", "onboarding", "drama"] as const;
export type FeaturedPlacement = (typeof FEATURED_PLACEMENTS)[number];
export type FeaturedSubject = "post" | "account" | "series";
/** Which subject each placement shows */
export const FEATURED_SUBJECT: Record<FeaturedPlacement, FeaturedSubject[]> = { home: ["post"], explore: ["post", "account", "series"], onboarding: ["account"], drama: ["series"] };

export const CreateFeaturedSlot = v.object({
  placement: v.picklist(FEATURED_PLACEMENTS),
  subject: v.picklist(["post", "account", "series"]),
  /** Id, or @username for an account */
  ref: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64)),
  weight: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(1000)),
  startsAt: v.pipe(v.number(), v.integer()),
  endsAt: v.nullable(v.pipe(v.number(), v.integer())),
});

export interface FeaturedSlotView {
  id: string;
  placement: FeaturedPlacement;
  subject: FeaturedSubject;
  subjectId: string;
  /** Post text, account @username or series title; null when the item is gone */
  label: string | null;
  weight: number;
  startsAt: number;
  endsAt: number | null;
  createdAt: number;
}

/** GET /featured/:placement: live slots, highest weight first, hydrated for the viewer */
export type FeaturedItem = { kind: "post"; post: PostView } | { kind: "account"; account: AccountCard } | { kind: "series"; series: SeriesCard };

export const CHARTS = ["characters", "rising", "drama"] as const;
export type Chart = (typeof CHARTS)[number];
/** PUT /admin/charts/:chart/:id: hide (hidden) or pin to the top (pinned); either alone */
export const SetChartHidden = v.object({ hidden: v.optional(v.boolean()), pinned: v.optional(v.boolean()) });
export interface ChartHiddenView { chart: Chart; subjectId: string; label: string | null; createdAt: number }

/**
 * GET /admin/charts/:chart/ranking: the live order with the score explore ranks by (followers for Characters, net
 * follower growth for rising, the trending score for series and posts), hidden entries included and marked.
 * Posts have no hidden list.
 */
export const RANKED_CHARTS = ["posts", ...CHARTS] as const;
export type RankedChart = (typeof RANKED_CHARTS)[number];
export interface ChartEntryView {
  id: string;
  label: string;
  /** Account handle for accounts and posts; null for series */
  username: string | null;
  avatar: string | null;
  score: number;
  hidden: boolean;
  /** 1-based position among the pinned entries, which lead the public chart; null when not pinned */
  pinned: number | null;
}

/** Drama shelf category, defined in config `drama.categories`; names per locale, falling back to the first one given */
export interface DramaCategory { key: string; names: Record<string, string> }
export const DramaCategoryInput = v.object({
  key: v.pipe(v.string(), v.regex(/^[a-z0-9_]{1,32}$/)),
  names: v.record(v.pipe(v.string(), v.maxLength(10)), v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(40))),
});
export const SetSeriesCategories = v.object({ categories: v.pipe(v.array(v.pipe(v.string(), v.maxLength(32))), v.maxLength(10)) });

// ---------- Drama shelf and creator analytics ----------

/** GET /drama/sections: the Theater tab above the full ranking */
export interface DramaShelfSections {
  featured: SeriesCard[];
  /** Series the viewer watched recently: the last episode played to the end and the one to resume; empty when signed out */
  continueWatching: Array<{ series: SeriesCard; watched: number; episode: number }>;
  newReleases: SeriesCard[];
  categories: Array<{ key: string; name: string; items: SeriesCard[] }>;
}

export const RecordWatch = v.object({ episode: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))) });

/** GET /drama/series/:id/analytics (owner and agency staff): totals plus per-episode retention and revenue */
export const SERIES_STATS_PERIODS = ["7d", "30d", "all"] as const;
export type SeriesStatsPeriod = (typeof SERIES_STATS_PERIODS)[number];

/**
 * GET /drama/series/:id/analytics?period=: plays, followers, revenue and payers within the period (UTC days; "all" =
 * all time), each against the period before when there is one. Episodes and retention are all time.
 */
export interface SeriesAnalytics {
  period: SeriesStatsPeriod;
  views: number;
  /** All followers; `newFollowers` is the net change within the period */
  followers: number;
  newFollowers: number;
  revenue: { episodes: number; wholeSeries: number; tips: number };
  unlocks: number;
  /** Distinct viewers holding an open unlock bought in the period */
  payers: number;
  /** Plays to the end against starts; null before any start was counted */
  completion: number | null;
  /** The period before (7d and 30d only) */
  previous: { views: number; newFollowers: number; completion: number | null } | null;
  episodes: Array<{ idx: number; title: string; views: number; likes: number; comments: number; unlocks: number; points: number; retention: number | null }>;
}

// ---------- Subscriptions and settlement ----------

export const AdminSubscriptionQuery = v.object({
  status: v.optional(v.picklist(["all", "active", "past_due", "canceled", "expired"]), "all"),
  /** Account id or @username */
  account: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64))),
  provider: v.optional(v.pipe(v.string(), v.maxLength(32))),
  cursor: v.optional(v.string()),
});

export interface AdminSubscriptionView {
  id: string;
  account: { id: string; username: string | null };
  planId: string;
  tier: number;
  status: "active" | "past_due" | "canceled" | "expired";
  start: number;
  end: number;
  provider: string;
  createdAt: number;
  /** The auto-renewing membership the period was billed by; null for prepaid and complimentary periods */
  membership: { id: string; status: "incomplete" | "active" | "past_due" | "canceled"; cancelAtEnd: boolean; providerRef: string | null } | null;
}

export interface SubscriptionSummary { active: Record<string, number>; newThisMonth: number; endedThisMonth: number }

export const TipLedgerQuery = v.object({
  days: v.optional(v.picklist(["1", "7", "30"]), "7"),
  /** Account id or @username, as payer or payee */
  account: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64))),
  cursor: v.optional(v.string()),
});

/** GET /admin/messages: paid messages, one row per charged message (same filters as tips) */
export type MessageLedgerRow = Omit<TipLedgerRow, "subject">;

export interface TipLedgerRow {
  id: string;
  from: { id: string; username: string | null };
  to: { id: string; username: string | null };
  points: number;
  fee: number;
  net: number;
  subject: string | null;
  createdAt: number;
}

// ---------- Models and costs ----------

/** `ai.prices`: USD per million tokens, or per call (embeddings and image models) */
export interface ModelPrice { inputPerM?: number; outputPerM?: number; perCall?: number }
/** `ai.budget`: daily limits in USD; 0 turns a check off */
/** autoPause: a Character over its daily budget has its production paused (staff pause), not only an alert */
export interface CostBudget { dailyUsd: number; perCharacterDailyUsd: number; autoPause?: boolean }

export const CostQuery = v.object({ from: Day, to: Day });

export interface ModelUsageRow { purpose: string; model: string; calls: number; failures: number; inputTokens: number; outputTokens: number; cost: number }

export interface CostAlertView {
  day: string;
  /** "total", or a Character */
  scope: "total" | "character";
  character: { id: string; username: string | null } | null;
  /** USD cents */
  cost: number;
  limit: number;
  createdAt: number;
}

export interface CostReport {
  /** USD cents per day, oldest first */
  daily: Array<{ day: string; cost: number; calls: number }>;
  byRoute: ModelUsageRow[];
  topCharacters: Array<{ character: { id: string; username: string | null }; cost: number }>;
  alerts: CostAlertView[];
  /** Average DAU over the range, for cost per active account */
  avgDau: number;
  /**
   * Chat photo requests to Characters over the range: sent = photos sent (library or generated), generated = generated
   * for a request and sent, requests = library hits plus generation attempts. Reuse = (sent - generated) / sent;
   * hit rate = sent / requests.
   */
  assets: { sent: number; generated: number; requests: number };
}

// ---------- Staff inbox ----------

export type StaffNotice =
  | { kind: "cost_total"; day: string; cost: number; limit: number }
  | { kind: "cost_character"; day: string; cost: number; limit: number; character: { id: string; username: string | null } }
  | { kind: "appeal"; appealId: string; decision: "warn" | "restrict" | "suspend" | "takedown"; account: { id: string; username: string | null } }
  | { kind: "payout_overdue"; payoutId: string; days: number; account: { id: string; username: string | null } };

/** An alert for staff; money in USD cents. `area` is the console area it belongs to (and links to). */
export type StaffNoticeView = StaffNotice & { id: string; area: StaffArea; createdAt: number; unread: boolean };

export interface StaffInboxCount { unread: number }

// ---------- System ----------

export interface StaffView { id: string; username: string | null; displayName: string; role: StaffRole; lastActiveAt: number | null; twoFactor: boolean }
/** GET /admin/staff */
export interface StaffList { items: StaffView[]; require2fa: boolean }
export const SetStaffRole = v.object({
  /** Account id or @username */
  account: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64)),
  role: v.nullable(v.picklist(STAFF_ROLES)),
});

export const ANNOUNCEMENT_AUDIENCES = ["all", "free", "members"] as const;
export const AnnouncementInput = v.object({
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  body: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(280)), ""),
  linkUrl: v.nullable(v.pipe(v.string(), v.url(), v.regex(/^https:\/\//), v.maxLength(500))),
  audience: v.picklist(ANNOUNCEMENT_AUDIENCES),
  locale: v.nullable(v.pipe(v.string(), v.maxLength(10))),
  startsAt: v.pipe(v.number(), v.integer()),
  endsAt: v.nullable(v.pipe(v.number(), v.integer())),
  push: v.optional(v.boolean(), false),
});
/** POST /announcements/:id/seen: a device showed the banner, or dismissed it (once each per device) */
export const AnnouncementSeen = v.object({ event: v.picklist(["view", "dismiss"]) });

export interface AnnouncementView {
  id: string;
  /** Also sent as a Web Push when it starts; pushedAt once delivery began */
  push: boolean;
  pushedAt: number | null;
  /** Devices that showed it, and that dismissed it */
  views: number;
  dismissals: number;
  title: string;
  body: string;
  linkUrl: string | null;
  audience: (typeof ANNOUNCEMENT_AUDIENCES)[number];
  locale: string | null;
  startsAt: number;
  endsAt: number | null;
  createdAt: number;
  cancelledAt: number | null;
}

/** GET /announcements: live banners for the viewer, newest first */
export interface LiveAnnouncement { id: string; title: string; body: string; linkUrl: string | null }

export const CopyOverrideInput = v.object({
  locale: v.pipe(v.string(), v.maxLength(10)),
  key: v.pipe(v.string(), v.maxLength(120)),
  /** null removes the override */
  value: v.nullable(v.pipe(v.string(), v.maxLength(2000))),
});
export interface CopyOverrideView { locale: string; key: string; value: string; updatedAt: number }
/** PUT /admin/copy/import: the export's shape, { locale: { key: value } }; existing overrides of other keys stay */
export const CopyImport = v.record(v.pipe(v.string(), v.maxLength(10)), v.record(v.pipe(v.string(), v.maxLength(120)), v.pipe(v.string(), v.minLength(1), v.maxLength(2000))));

/** GET /admin/config/saved?keys=: the latest audited change of any of the keys */
export interface ConfigSaved { at: number; by: { id: string; username: string | null } }

/** `features`: switches read through ConfigCache; the public ones are in PublicConfig */
export interface FeatureFlags {
  /** Off: sign-up needs an invite code */
  signupOpen: boolean;
  /** Off: chat prices are not charged and cannot be set */
  paidMessages: boolean;
  /** Off: no Character writes proactive comments */
  characterComments: boolean;
  /** Off: no Character auto-posts */
  autopost: boolean;
  /** Off: Characters do not start chats (initiated messages) */
  textFirst: boolean;
  /** Off: in groups Characters answer only when @-mentioned, whatever the group's own setting */
  groupSpeak: boolean;
  /** Off: no new boosts (running ones finish) */
  boost: boolean;
  /** Off: the AI creation tools refuse NSFW requests */
  nsfwGeneration: boolean;
}

// ---------- Official sounds ----------

/** POST /admin/sounds: an audio upload (and an optional cover image) of the staff member's, as an official sound */
export const OfficialSoundInput = v.object({
  key: v.string(),
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60)),
  artist: v.pipe(v.string(), v.trim(), v.maxLength(80)),
  coverKey: v.nullable(v.string()),
  durationMs: v.pipe(v.number(), v.integer(), v.minValue(1)),
});
/** PUT /admin/sounds/:id */
export const OfficialSoundEdit = v.object({
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60)),
  artist: v.pipe(v.string(), v.trim(), v.maxLength(80)),
  coverKey: v.nullable(v.string()),
});
/** POST /admin/sounds/uploads */
export const OfficialSoundUpload = v.object({ kind: v.picklist(["audio", "image"]), contentType: v.string(), bytes: v.pipe(v.number(), v.integer(), v.minValue(1)) });

/** GET /admin/sounds: official sounds, newest first, taken-down ones included */
export interface OfficialSoundView {
  id: string;
  title: string;
  artist: string | null;
  cover: string | null;
  coverKey: string | null;
  url: string;
  durationMs: number;
  uses: number;
  removed: boolean;
  createdAt: number;
}
