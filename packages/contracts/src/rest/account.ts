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
}

/** GET /accounts/u/:username */
export interface ProfileView extends AccountSummary {
  bio: string;
  banner: string | null;
  counts: { followers: number; following: number; posts: number };
  isPrivate: boolean;
  viewer: { following: boolean; isSelf: boolean };
  createdAt: string;
  /** Live Stories for the avatar ring (unseen = not yet seen by the viewer); null when none are visible */
  stories: { total: number; unseen: number } | null;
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
