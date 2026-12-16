import * as v from "valibot";
import type { MeView } from "./account.ts";
import type { CreatorStatus, OrderView, PayoutView, Plan, PointsBalance } from "./commerce.ts";
import { PageQuery, type Verified } from "./common.ts";
import type { SubscriptionSummary } from "./console.ts";
import type { DramaPricing, SeriesStatus } from "./drama.ts";

export const STAFF_ROLES = ["admin", "moderator", "finance", "config"] as const;
/** Staff roles. Admins use every console area; the others only the areas STAFF_AREAS gives them. */
export type StaffRole = (typeof STAFF_ROLES)[number];

/**
 * Admin console areas and the roles besides admin that may use each. The API checks every admin route against its
 * area (apps/api/src/lib/staff.ts); the console shows only the sections and actions of the viewer's areas.
 */
export const STAFF_AREAS = {
  dashboard: ["finance"],
  /** Account search and detail */
  accounts: ["moderator", "finance"],
  /** Suspend, warn, restrict */
  standing: ["moderator"],
  /** Character list and production pause */
  characters: ["moderator"],
  /** Reports, AI blocks, content search, takedowns, NSFW marks, the drama list */
  moderation: ["moderator"],
  boosts: ["moderator", "finance"],
  /** Orders and refunds */
  orders: ["finance"],
  subscriptions: ["finance"],
  payouts: ["finance"],
  tips: ["finance"],
  /** Per-account cut overrides */
  cuts: ["finance"],
  plans: ["finance", "config"],
  /** Config keys: the raw editor, pricing editors, feature switches, referral rewards, model budgets */
  config: ["config"],
  /** Official sounds for Stories and chats */
  sounds: ["config"],
  costs: ["config"],
  announcements: ["config"],
  copy: ["config"],
  inbox: ["moderator", "finance", "config"],
  /** One's own second factors (authenticator app, passkeys, recovery codes) */
  security: ["moderator", "finance", "config"],
  /** Gold check, complimentary tier, points grants */
  grants: [],
  /** Official Characters, featured slots, hidden chart entries, drama categories, topics */
  curation: [],
  creators: [],
  oidc: [],
  /** Staff roles, reserved usernames, maintenance backfills, reindexing */
  system: [],
  audit: [],
} as const satisfies Record<string, ReadonlyArray<Exclude<StaffRole, "admin">>>;
export type StaffArea = keyof typeof STAFF_AREAS;

export function staffCan(role: StaffRole | null | undefined, area: StaffArea): boolean {
  return role === "admin" || (!!role && (STAFF_AREAS[area] as readonly StaffRole[]).includes(role));
}

/** GET /admin/auth/config: what the console needs to render its sign-in page */
export interface AdminAuthConfig { googleClientId: string; turnstileSiteKey: string }

/** Admin sign-in and refresh responses. Only staff accounts get a session. */
export interface AdminTokenResponse {
  accessToken: string;
  expiresIn: number;
  account: { id: string; username: string | null; role: StaffRole };
}

// ---------- Staff two-factor sign-in ----------

export type TwoFactorMethod = "totp" | "passkey" | "recovery";

/**
 * Answer to the email code or Google step when a second factor is due. verify: the staff member has factors and
 * proves one (POST /admin/auth/2fa/*); enrol: staff.require_2fa is on and they have none, so they set one up
 * (POST /admin/auth/2fa/enrol/*) before any session exists. The ticket lives 10 minutes and names the account.
 */
export interface AdminTwoFactorChallenge {
  twoFactor: { ticket: string; mode: "verify" | "enrol"; methods: TwoFactorMethod[] };
}

export type AdminSignInResponse = AdminTokenResponse | AdminTwoFactorChallenge;

/** The first factor makes ten recovery codes; they are returned this once and only hashes are kept */
export interface RecoveryCodes { recoveryCodes: string[] | null }

/** Enrolment finished at sign-in: the session, and the recovery codes when this was the first factor */
export type AdminEnrolled = AdminTokenResponse & RecoveryCodes;

/** A new authenticator-app secret: base32, and the otpauth:// URI the console shows as a QR code */
export interface TotpSetup { secret: string; uri: string }

/** Options for navigator.credentials.create() (register) or .get() (authenticate); binary fields are base64url */
export interface PasskeyOptions {
  challengeId: string;
  challenge: string;
  rpId: string;
  /** register only: the WebAuthn user handle (the account id) and its names */
  user: { id: string; name: string; displayName: string } | null;
  /** register: credentials to exclude; authenticate: credentials allowed */
  credentialIds: string[];
  timeoutMs: number;
}

const B64 = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]*$/), v.maxLength(16384));
const Ticket = v.pipe(v.string(), v.maxLength(1000));
const OtpCode = v.pipe(v.string(), v.trim(), v.maxLength(20));

export const PasskeyRegistration = v.object({ clientDataJSON: B64, attestationObject: B64 });
export const PasskeyAssertion = v.object({ id: B64, clientDataJSON: B64, authenticatorData: B64, signature: B64 });

export const TwoFactorTicket = v.object({ ticket: Ticket });
export const TwoFactorVerify = v.object({ ticket: Ticket, method: v.picklist(["totp", "recovery"]), code: OtpCode });
export const TwoFactorPasskey = v.object({ ticket: Ticket, challengeId: v.string(), credential: PasskeyAssertion });
export const TotpConfirm = v.object({ code: OtpCode });
export const TwoFactorTotpConfirm = v.object({ ticket: Ticket, code: OtpCode });
export const PasskeyAdd = v.object({ challengeId: v.string(), name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(40)), credential: PasskeyRegistration });
export const TwoFactorPasskeyAdd = v.object({ ticket: Ticket, ...PasskeyAdd.entries });

/** GET /admin/security: the signed-in staff member's own factors */
export interface StaffSecurityView {
  /** staff.require_2fa: the last factor cannot be removed */
  required: boolean;
  totp: { id: string; createdAt: number; lastUsedAt: number | null } | null;
  passkeys: Array<{ id: string; name: string; createdAt: number; lastUsedAt: number | null }>;
  recoveryCodesLeft: number;
}

export const AdminGoogleSignIn = v.object({ code: v.string(), redirectUri: v.pipe(v.string(), v.url()) });

// ---------- Accounts and Characters ----------

export type AccountStatus = MeView["status"];

export const AdminAccountQuery = v.object({
  /** Username prefix, exact account ID, or an email address */
  q: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(254))),
  kind: v.optional(v.picklist(["human", "character"])),
  status: v.optional(v.picklist(["pending", "active", "suspended", "deleting", "deleted"])),
  /** blue: Blue tier or above; gold: gold check; restricted: under a rate-limit penalty now */
  flag: v.optional(v.picklist(["blue", "gold", "restricted"])),
  cursor: v.optional(v.string()),
});

export interface AdminAccountRow {
  id: string;
  kind: "human" | "character";
  username: string | null;
  displayName: string;
  verified: Verified;
  tier: number;
  status: AccountStatus;
  role: StaffRole | null;
  followers: number;
  createdAt: number;
  /** Bought plus granted points (not earnings) */
  points: number;
  /** Characters the account owns */
  characters: number;
}

export interface AdminAccountDetail extends Omit<AdminAccountRow, "points" | "characters"> {
  emails: string[];
  birthday: string | null;
  points: PointsBalance;
  /** Characters this account owns */
  characters: number;
  creator: CreatorStatus;
  openReports: number;
  /** Set for Characters */
  character: { owner: { id: string; username: string | null } | null; reviewStatus: "pending" | "approved" | "rejected"; reviewNote: string | null; nsfw: boolean } | null;
}

/** Only the gold check is set by hand; the blue check follows the subscription */
export const SetGoldCheck = v.object({ verified: v.nullable(v.literal("gold")) });

// ---------- Moderation ----------

/** "comment" is an episode comment; post replies are posts. "sound" is a Story sound. "group" is a group chat (its id). */
export const REPORT_SUBJECTS = ["post", "account", "story", "episode", "message", "comment", "sound", "group", "series"] as const;
export type ReportSubject = (typeof REPORT_SUBJECTS)[number];
/** Reasons offered by the report sheet, stored as the code (AI blocks store "ai: <labels>" instead). */
export const REPORT_REASONS = ["spam", "harassment", "unmarked_nsfw", "impersonation", "minors", "copyright", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
/** Labels of the AI check that can block (the default `moderation.thresholds` keys); a decision's reason is one of these or a report reason */
export const AI_LABELS = ["child_sexual_exploitation", "real_person_sexual", "sex_crimes", "violent_crimes", "indiscriminate_weapons", "hate", "spam"] as const;
export type AiLabel = (typeof AI_LABELS)[number];

/** Suspension carries a reason code and note for the statement of reasons */
export const SetAccountStatus = v.object({
  status: v.picklist(["active", "suspended"]),
  reason: v.optional(v.picklist(REPORT_REASONS)),
  note: v.optional(v.pipe(v.string(), v.maxLength(500))),
});

/** POST /reports */
export const CreateReport = v.object({ subject: v.picklist(REPORT_SUBJECTS), id: v.pipe(v.string(), v.minLength(1), v.maxLength(200)), reason: v.picklist(REPORT_REASONS) });

/** A message lives in its conversation's Durable Object, so its report subject id names both. */
export function messageReportId(conversationId: string, messageId: string): string {
  return `${conversationId}:${messageId}`;
}

export function parseMessageReportId(subjectId: string): { conversationId: string; messageId: string } | null {
  const i = subjectId.lastIndexOf(":");
  if (i <= 0 || i === subjectId.length - 1) return null;
  return { conversationId: subjectId.slice(0, i), messageId: subjectId.slice(i + 1) };
}
/** Subjects staff can take down and restore. Series are never reported, so they are taken down by id. */
export const ModeratedKind = v.picklist(["post", "story", "episode", "series", "comment", "sound"]);
export type ModeratedKind = v.InferOutput<typeof ModeratedKind>;

export interface ModerationTarget {
  kind: ReportSubject;
  id: string;
  author: { id: string; username: string | null } | null;
  /** Post or comment text, episode or series title, sound title, or account display name */
  text: string;
  mediaUrl: string | null;
  /** Sounds: the audio, so staff can listen before a takedown */
  audioUrl?: string;
  /** Groups: the newest messages, oldest first */
  excerpt?: Array<{ username: string | null; text: string }>;
  removed: boolean;
}

export interface ReportView {
  id: string;
  /** null when the AI scan filed it */
  reporterId: string | null;
  subject: ReportSubject;
  subjectId: string;
  reason: string;
  createdAt: number;
  /** null when the subject no longer exists */
  target: ModerationTarget | null;
  /** Open reports on the same subject, this one included */
  openCount: number;
  /**
   * The AI's read of the subject, with confidence where known: its latest block (`block`, posts and comments), else
   * the check the first report started (`report`; `likely`: a label crossed its blocking threshold). A check never
   * takes anything down by itself.
   */
  ai: { labels: string[]; scores: Record<string, number> | null; likely: boolean; source: "block" | "report" } | null;
  /** Takedowns and restrictions on the author's record that stand (not reversed) */
  history: number;
}

/** Review state of an AI block of live content; null for blocks only logged (never live, or never kept for review) */
export type BlockStatus = "pending" | "confirmed" | "overturned";
export const BLOCK_STATUSES = ["pending", "confirmed", "overturned"] as const satisfies readonly BlockStatus[];

/**
 * GET /admin/moderation/blocks: what the AI scan blocked, newest first. held: the objects are in quarantine;
 * preview_url is a short-lived staff link to them (a video's poster frame), or the public object once restored.
 * excerpt: the blocked text of posts, comments and Character profiles.
 */
export interface ModerationBlockView {
  id: string;
  subject: string;
  subject_id: string;
  owner_id: string | null;
  labels: string[];
  /** Model confidence per label (0..1); null when unknown (rule-based labels, older blocks) */
  scores: Record<string, number> | null;
  created_at: number;
  status: BlockStatus | null;
  held: boolean;
  preview_url: string | null;
  excerpt: string | null;
  reviewed_by: string | null;
  reviewed_at: number | null;
}

export const BlockQuery = v.object({ ...PageQuery.entries, status: v.optional(v.picklist([...BLOCK_STATUSES, "all"]), "pending"), label: v.optional(v.pipe(v.string(), v.regex(/^[a-z_]{1,40}$/))) });

/** GET /admin/reports: open reports, oldest first; reason "ai" = filed by the AI scan; q = a subject id or @username */
export const ReportQuery = v.object({ ...PageQuery.entries, reason: v.optional(v.pipe(v.string(), v.regex(/^[a-z_]{1,40}$/))), q: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64))) });
/** POST /admin/moderation/blocks/:id: confirm keeps the block (still appealable); overturn restores the item */
export const ReviewBlock = v.object({ action: v.picklist(["confirm", "overturn"]) });

export const ResolveReport = v.object({ action: v.picklist(["actioned", "dismissed"]) });

/** What waits for staff in Moderation: open reports, pending AI blocks, open appeals */
export interface ModerationCounts { reports: number; blocks: number; appeals: number }

/** GET /admin/reports/done: closed reports, latest closed first */
export const DoneReportQuery = v.object({ ...PageQuery.entries, status: v.optional(v.picklist(["all", "actioned", "dismissed"]), "all") });
export interface DoneReportView extends Omit<ReportView, "openCount" | "ai" | "history"> {
  status: "actioned" | "dismissed";
  /** null for reports closed before this was recorded */
  resolvedAt: number | null;
  /** null when the system closed it or it was not recorded */
  resolvedBy: { id: string; username: string | null } | null;
}
/** reason: the takedown's reason code; without it the open reports' most common reason (else "other") */
export const ContentAction = v.object({ action: v.picklist(["remove", "restore"]), reason: v.optional(v.picklist(REPORT_REASONS)) });

// ---------- Drama ----------

/** "reported": series with open reports on their episodes or episode comments */
export const AdminSeriesQuery = v.object({
  status: v.optional(v.picklist(["all", "ongoing", "completed", "draft", "reported", "removed"]), "all"),
  /** Title words, or "@username" / an account id for the series that account runs or leads */
  q: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(80)), ""),
  cursor: v.optional(v.string()),
});

export interface AdminSeriesView {
  id: string;
  title: string;
  cover: string | null;
  lead: { id: string; username: string | null; displayName: string; avatar: string | null; verified: Verified };
  owner: { id: string; username: string | null };
  status: SeriesStatus;
  episodes: number;
  pricing: DramaPricing;
  createdAt: number;
  /** Open reports on its episodes and episode comments; only counted by the "reported" filter, null otherwise */
  openReports: number | null;
  /** Points paid for unlocks in the last 7 days, refunded ones left out */
  revenue7d: number;
  nsfw: boolean;
}

// ---------- Topics ----------

export const AdminTopicQuery = v.object({
  filter: v.optional(v.picklist(["trending", "recommended", "official", "blocked"]), "trending"),
  /** Tag prefix, with or without the leading # */
  q: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(50)), ""),
  cursor: v.optional(v.string()),
});
export type AdminTopicFilter = v.InferOutput<typeof AdminTopicQuery>["filter"];

export interface AdminTopicView {
  tag: string;
  posts: number;
  /** Trending score (recent posts, decayed); 0 when idle or blocked */
  score: number;
  /** null when not blocked */
  blockedAt: number | null;
  /** null when not recommended (recommended topics lead the public trending list) */
  recommendedAt: number | null;
  official: boolean;
  /** Accounts following the topic */
  followers: number;
  /** Posts tagged in the last 7 days */
  week: number;
}

export const SetTopicBlocked = v.object({ blocked: v.boolean() });
/** PUT /admin/topics/:tag/curation: recommend in the trending list and/or mark as official (creates the topic if new) */
export const SetTopicCuration = v.object({ recommended: v.optional(v.boolean()), official: v.optional(v.boolean()) });

// ---------- Orders, plans, payouts ----------

export const ADMIN_ORDER_KINDS = ["points", "subscription", "character_slot"] as const;
export const ADMIN_ORDER_STATUSES = ["pending", "paid", "failed", "refunded", "disputed"] as const;
export const AdminOrderQuery = v.object({
  account: v.optional(v.pipe(v.string(), v.maxLength(64))),
  kind: v.optional(v.picklist(ADMIN_ORDER_KINDS)),
  status: v.optional(v.picklist(ADMIN_ORDER_STATUSES)),
  before: v.optional(v.string()),
});

/** Orders page header, USD only; the month is the current UTC month */
export interface OrderStats {
  subscriptions: SubscriptionSummary;
  /** Points packs paid this month, minor units */
  topupMinor: number;
  /** Orders paid this month that were refunded since */
  refunds: number;
  refundMinor: number;
}

/** Payouts page header: points moved this month (UTC) and payouts in USD */
export interface PayoutStats {
  tips: number;
  messages: number;
  /** What payers paid minus what payees earned (tips, paid messages, unlocks) */
  cut: number;
  /** cut over what payers paid; null when nothing was paid */
  cutPct: number | null;
  pending: number;
  pendingMinor: number;
  sentMinor: number;
}

export interface AdminOrderView extends OrderView {
  accountId: string;
  username: string | null;
  provider: string;
  /** A charge of a membership that still renews; refunding it stops the renewals */
  renews: boolean;
}

export interface AdminPayoutView extends PayoutView { username: string | null }
/**
 * POST /admin/maintenance/legacy-payouts: requests made under Stripe Connect (no network) that were rejected with their
 * points returned, and the approved or processing ones with no network left for staff to check in Stripe.
 */
export interface LegacyPayoutsResult { rejected: string[]; unresolved: string[] }

export interface AdminPlanView extends Plan { active: boolean }

export const PlanInput = v.object({
  tier: v.pipe(v.number(), v.integer(), v.minValue(1)),
  period: v.picklist(["month", "year"]),
  periodDays: v.pipe(v.number(), v.integer(), v.minValue(1)),
  priceMinor: v.pipe(v.number(), v.integer(), v.minValue(1)),
  currency: v.pipe(v.string(), v.length(3), v.toUpperCase()),
  active: v.boolean(),
});
export type PlanInput = v.InferOutput<typeof PlanInput>;

/** sent records the transaction hash of a payout staff sent from the treasury; failed returns the points */
export const PayoutAction = v.object({
  action: v.picklist(["approve", "reject", "sent", "failed"]),
  note: v.optional(v.pipe(v.string(), v.maxLength(500))),
  txHash: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(100))),
});

// ---------- OIDC clients ----------

export const OIDC_SCOPES = ["openid", "profile", "email", "drama:read", "drama:write", "characters:read"] as const;
export type OidcScope = (typeof OIDC_SCOPES)[number];

export interface OidcClientView {
  clientId: string;
  name: string;
  redirectUris: string[];
  scopes: OidcScope[];
  firstParty: boolean;
  /** Has a client secret (false = public PKCE-only client) */
  confidential: boolean;
  createdAt: number;
  disabledAt: number | null;
}

/** https only, except loopback for a studio running locally */
const RedirectUri = v.pipe(v.string(), v.url(), v.regex(/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/)/));

export const CreateOidcClient = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  redirectUris: v.pipe(v.array(RedirectUri), v.minLength(1), v.maxLength(10)),
  scopes: v.pipe(v.array(v.picklist(OIDC_SCOPES)), v.minLength(1), v.check((s) => s.includes("openid"), "openid required")),
  confidential: v.boolean(),
  firstParty: v.boolean(),
});

export const SetOidcClientDisabled = v.object({ disabled: v.boolean() });

/** Returned once on create and on rotate; only the hash is stored */
export interface OidcClientSecret { clientId: string; clientSecret: string | null }

// ---------- Config and creator program ----------

/** value is the stored JSON text */
export interface ConfigEntry { key: string; value: string; updatedAt: number; updatedBy: string | null }
export const SetConfig = v.object({ value: v.unknown() });

export interface CreatorApplication { accountId: string; username: string | null; appliedAt: number }
export const DecideCreator = v.object({ approve: v.boolean(), note: v.optional(v.pipe(v.string(), v.maxLength(500))) });
/** GET /admin/creators?status=approved|suspended: members, latest decision first; note is the removal reason */
export interface CreatorMember { accountId: string; username: string | null; status: "approved" | "suspended"; decidedAt: number | null; note: string | null }
/** Remove from the program (reason required) or reinstate */
export const SuspendCreator = v.object({ reason: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)) });

// ---------- Audit log ----------

/** GET /admin/audit: newest first. `actor` is an account ID or @username; `action` is exact ("config.set") or an area ("config"). */
/** Audit categories: the action areas ("<area>.<verb>") each one covers */
export const AUDIT_CATEGORIES = {
  config: ["config", "plan", "copy", "featured", "announcement", "maintenance", "oidc"],
  accounts: ["account", "staff", "username", "creator", "character", "appeal"],
  content: ["post", "story", "series", "episode", "comment", "answer", "review", "report", "block", "group", "topic", "link", "chart", "sound"],
  payouts: ["payout", "order", "membership", "boost", "cost_alert", "heat_pool"],
} as const;
export type AuditCategory = keyof typeof AUDIT_CATEGORIES;
export const AuditQuery = v.object({
  actor: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64))),
  action: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64))),
  category: v.optional(v.picklist(Object.keys(AUDIT_CATEGORIES) as AuditCategory[])),
  /** Exact target (an account id, a config key, ...) */
  target: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(200))),
  cursor: v.optional(v.string()),
  limit: v.optional(v.pipe(v.string(), v.transform(Number), v.integer(), v.minValue(1), v.maxValue(100)), "50"),
});

export interface AuditEntryView {
  id: string;
  actorId: string;
  actorUsername: string | null;
  action: string;
  target: string | null;
  /** JSON as recorded; shown verbatim */
  detail: string | null;
  createdAt: number;
}

// ---------- Appeals ----------

/** GET /admin/appeals: one status at a time, optionally one account (@username or id) */
export const AdminAppealQuery = v.object({
  status: v.optional(v.picklist(["open", "upheld", "reversed"]), "open"),
  account: v.optional(v.pipe(v.string(), v.maxLength(64))),
  cursor: v.optional(v.string()),
});
export interface AdminAppealView {
  id: string;
  status: "open" | "upheld" | "reversed";
  text: string;
  note: string | null;
  createdAt: number;
  decidedAt: number | null;
  decidedBy: { id: string; username: string | null } | null;
  account: { id: string; username: string | null };
  /** The decision appealed; actorId is the staff member who took it (null when automated) */
  decision: { id: string; kind: "warn" | "restrict" | "suspend" | "takedown"; reason: string; until: number | null; subject: string | null; subjectId: string | null; createdAt: number; actorId: string | null };
}
/** POST /admin/appeals/:id */
export const DecideAppeal = v.object({ outcome: v.picklist(["upheld", "reversed"]), note: v.optional(v.pipe(v.string(), v.maxLength(1000))) });
