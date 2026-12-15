import * as v from "valibot";
import type { AccountSummary, Verified } from "./common.ts";
import type { TierEntitlements } from "./commerce.ts";
import type { DramaPriceBounds } from "./drama.ts";

/** GET /accounts/me */
export interface MeView {
  id: string;
  username: string | null;
  displayName: string;
  tier: number;
  verified: Verified;
  status: "pending" | "active" | "suspended" | "deleting" | "deleted";
  role: "admin" | "moderator" | null;
  isPrivate: boolean;
  /** IANA time zone; null until the first sign-in that sends one */
  timeZone: string | null;
  /** Characters may send the first text their night wrote */
  textFirst: boolean;
}

/** GET /accounts/u/:username */
export interface ProfileView extends AccountSummary {
  bio: string;
  banner: string | null;
  counts: { followers: number; following: number; posts: number };
  isPrivate: boolean;
  viewer: {
    following: boolean;
    /** A follow request to this private account is pending */
    requested: boolean;
    isSelf: boolean;
    /** The viewer is the account or manages it (its Stories and Highlights) */
    manages: boolean;
    /** Posts, likes and follow lists are readable (public, approved follower, or managed by the viewer) */
    canView: boolean;
    blocking: boolean;
    muting: boolean;
  };
  createdAt: string;
  /** Live Stories for the avatar ring (unseen = not yet seen by the viewer); null when none are visible */
  stories: { total: number; unseen: number } | null;
}

/** PUT /accounts/:id/follow: following a private account creates a request instead */
export type FollowState = "none" | "requested" | "following";

/** GET /accounts/:id/follow-requests */
export interface FollowRequestView { account: AccountSummary; createdAt: string }

/** GET /me/blocks?kind=block|mute */
export interface BlockedAccountView { account: AccountSummary; kind: "block" | "mute"; createdAt: string }

/** GET /me/sessions: signed-in devices (one per refresh-token family) */
export interface SessionView {
  id: string;
  userAgent: string | null;
  country: string | null;
  createdAt: string;
  lastUsedAt: string;
  current: boolean;
}

/** GET /config: public client config */
export interface PublicConfig {
  tiers: Record<string, TierEntitlements>;
  boostPointsPerHour: number;
  extraSlotPoints: number;
  platformFeePct: number;
  minNsfwAge: number;
  dramaPriceBounds: DramaPriceBounds;
  googleClientId: string;
  turnstileSiteKey: string;
}

export interface NotificationView { id: string; kind: string; actor: AccountSummary | null; subjectId: string; createdAt: number; read: boolean }

/** GET /me/exports/:id/url: a short-lived link to a data export (subjectId of its export_ready notification) */
export interface ExportDownloadView { url: string; expiresAt: number }

/** Notification categories the account can switch off; notification kinds outside them (tips, exports) always arrive. */
export const NOTIFICATION_PREF_KEYS = ["likes", "replies", "mentions", "follows", "followRequests", "messages", "drama", "system"] as const;
export type NotificationPrefKey = (typeof NOTIFICATION_PREF_KEYS)[number];
/** GET/PUT /me/notification-prefs: true = on */
export type NotificationPrefs = Record<NotificationPrefKey, boolean>;
export const NotificationPrefsPatch = v.partial(
  v.object({
    likes: v.boolean(),
    replies: v.boolean(),
    mentions: v.boolean(),
    follows: v.boolean(),
    followRequests: v.boolean(),
    messages: v.boolean(),
    drama: v.boolean(),
    system: v.boolean(),
  }),
);

export interface ConversationSummary {
  conversationId: string;
  lastSeq: number;
  lastReadSeq: number;
  preview: string;
  updatedAt: number;
  peer: AccountSummary | null;
  unread: boolean;
}

/** A Story a chat message replies to, frozen on the message */
export interface ChatStoryRef { storyId: string; authorId: string; previewUrl: string; nsfw: boolean }

export interface ChatMessageView {
  seq: number;
  id: string;
  senderId: string;
  text: string;
  media: Array<{ key: string; kind: number; width: number; height: number; url: string }>;
  mediaRemoved: boolean;
  story: ChatStoryRef | null;
  charged: number;
  createdAt: number;
}

/** GET /chat/conversations/:id/messages: newest first; readUpTo per member; peer is the other member of a DM */
export interface ChatHistory {
  messages: ChatMessageView[];
  readUpTo: Record<string, number>;
  peer: AccountSummary | null;
}

/**
 * GET /chat/conversations/:id/previously: the "previously on" card of a chat with a Character, shown when the viewer
 * comes back after a while. `recap` is the newest night's bullets; `dream` what the Character dreamt since they last wrote.
 */
export interface PreviouslyView {
  show: boolean;
  /** Whole hours since the viewer last wrote */
  awayHours: number;
  recap: string[];
  dream: string | null;
}

/** POST /oauth/authorize/validate */
export interface ConsentInfo { clientName: string; scopes: string[]; firstParty: boolean }
