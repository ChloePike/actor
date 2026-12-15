import type { AccountSummary, Verified } from "./common.ts";
import type { TierEntitlements } from "./commerce.ts";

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
  googleClientId: string;
  turnstileSiteKey: string;
}

export interface NotificationView { id: string; kind: string; actor: AccountSummary | null; subjectId: string; createdAt: number; read: boolean }

export interface ConversationSummary {
  conversationId: string;
  lastSeq: number;
  lastReadSeq: number;
  preview: string;
  updatedAt: number;
  peer: AccountSummary | null;
  unread: boolean;
}

/** POST /oauth/authorize/validate */
export interface ConsentInfo { clientName: string; scopes: string[]; firstParty: boolean }
