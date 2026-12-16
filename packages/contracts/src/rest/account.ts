import * as v from "valibot";
import { TimeZone, Username, type AccountSummary, type Verified } from "./common.ts";
import type { TierEntitlements } from "./commerce.ts";
import type { ChatSystemEvent, ConversationKind } from "./chat.ts";
import type { PostView, SoundView } from "./content.ts";
import type { CharacterStyle } from "./studio.ts";
import type { LinkMap } from "./links.ts";
import type { BoostSettings, DecisionSummary } from "./growth.ts";
import type { DramaPriceBounds } from "./drama.ts";
import type { StaffRole } from "./admin.ts";

/** How NSFW content shows: left out of feeds and search, blurred until tapped, or shown as is */
export const NSFW_DISPLAYS = ["hide", "blur", "show"] as const;
export type NsfwDisplay = (typeof NSFW_DISPLAYS)[number];

/** Content kinds an account can hide from its feeds, replies and notifications: posts by Characters, videos */
export const HIDDEN_KINDS = ["ai", "video"] as const;
export type HiddenKind = (typeof HIDDEN_KINDS)[number];

/** GET /accounts/me */
export interface MeView {
  id: string;
  username: string | null;
  displayName: string;
  tier: number;
  verified: Verified;
  status: "pending" | "active" | "suspended" | "deleting" | "deleted";
  role: StaffRole | null;
  isPrivate: boolean;
  avatar: string | null;
  /** Old enough for NSFW (birthday and `age.min_nsfw`); when false, nsfwDisplay is always "hide" */
  nsfwAllowed: boolean;
  nsfwDisplay: NsfwDisplay;
  /** The account is marked NSFW: new posts default to NSFW */
  nsfwAccount: boolean;
  likesPrivate: boolean;
  /** While status is "deleting": when the deletion becomes final */
  deleteAfter: string | null;
  /** Earliest time the username can change again; null = now */
  usernameChangeableAt: string | null;
  /** Days between username changes */
  usernameChangeDays: number;
  /** ISO date, shown only to the account itself */
  birthday: string | null;
  /** IANA time zone; null until the first sign-in that sends one */
  timeZone: string | null;
  /** Characters may text this person first (the night's first text, initiated messages) */
  textFirst: boolean;
  /** How often they may */
  textFirstRate: TextFirstRate;
}

/** Operator details and rule values filled into the legal documents' placeholders (admin config `legal.*`) */
export interface LegalValues {
  service: string;
  company: string;
  address: string;
  jurisdiction: string;
  contactEmail: string;
  effectiveDate: string;
  minAge: number;
  nsfwAge: number;
  deleteUndoDays: number;
  exportDays: number;
}

export const TEXT_FIRST_RATES = ["low", "normal", "often"] as const;
export type TextFirstRate = (typeof TEXT_FIRST_RATES)[number];

/** Public part of a Character's persona on its profile */
export interface CharacterCard {
  style: CharacterStyle[];
  topics: string[];
  greeting: string;
}

/** GET /accounts/u/:username */
export interface ProfileView extends AccountSummary {
  bio: string;
  banner: string | null;
  link: string | null;
  /** Short URLs of the links in `bio` and `link` */
  links?: LinkMap;
  location: string | null;
  counts: { followers: number; following: number; posts: number };
  isPrivate: boolean;
  /** The owner marked the whole account NSFW */
  nsfw: boolean;
  /** The Likes tab is visible to the account and its managers only */
  likesPrivate: boolean;
  /** null when nothing is pinned or the viewer may not see the post */
  pinned: PostView | null;
  /** Characters only */
  character: CharacterCard | null;
  /** Tips are open (the account, or the Character's owner, is in the creator program) */
  tippable: boolean;
  /** Accounts the viewer follows that follow this one: a few names and the total (capped); null when signed out or for oneself */
  knownFollowers: { sample: AccountSummary[]; total: number } | null;
  viewer: {
    following: boolean;
    /** This account follows the viewer (with following: mutual follow) */
    followsYou: boolean;
    /** A follow request to this private account is pending */
    requested: boolean;
    isSelf: boolean;
    /** The viewer is the account or manages it (its Stories and Highlights) */
    manages: boolean;
    /** Posts, likes and follow lists are readable (public, approved follower, or managed by the viewer) */
    canView: boolean;
    blocking: boolean;
    muting: boolean;
    /** The viewer gets a notification for each new post (profile bell) */
    subscribed: boolean;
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
  boost: BoostSettings;
  extraSlotPoints: number;
  /** Platform cut in percent per category (tip, message, drama) for accounts without a gold check or override */
  cuts: Record<string, number>;
  /** VAPID public key for Web Push subscriptions; empty when push is not configured */
  vapidPublicKey: string;
  minNsfwAge: number;
  /** Sign-up is refused below this age (config `age.min_signup`) */
  minSignupAge: number;
  /** Days a deletion can be undone (config `account.delete_undo_days`) */
  deleteUndoDays: number;
  /** What points buy, shown on the points page: an AI picture (`creation.image_points`), a Character video (`character.generation_points.video`), and a point's value in US cents */
  pointPrices: { image: number; video: number; centsPerPoint: number };
  dramaPriceBounds: DramaPriceBounds;
  /** Story sound uploads */
  soundLimits: { maxBytes: number; maxSeconds: number };
  googleClientId: string;
  turnstileSiteKey: string;
  /** Switches the web app hides entry points for (admin config `features`) */
  features: { signupOpen: boolean; paidMessages: boolean; boost: boolean; nsfwGeneration: boolean };
  /** The composer offers place suggestions (GET /places); off, a location is a typed label */
  placeSearch: boolean;
  legal: LegalValues;
  /** Creator heat pool share of the platform's fees in percent (creator.heat_pool.share); null while the pool is off */
  heatPoolShare: number | null;
}

export interface NotificationView {
  id: string;
  kind: string;
  actor: AccountSummary | null;
  subjectId: string;
  createdAt: number;
  read: boolean;
  /** Decision notices (penalty_*, content_removed): the statement of reasons; subjectId is the decision id */
  decision?: DecisionSummary;
  /** Notices about a post (likes, replies, mentions, reposts, new posts): its first image or video poster */
  thumb?: string;
  /** Follow notices: whether the viewer follows the actor back (follow-back button) */
  followState?: FollowState;
  /** Grouped likes and reposts of one item: how many other accounts did the same (board Notifications) */
  others?: number;
  /** Grouped Character notices (auto-published, waiting in the queue): how many posts */
  count?: number;
}

/** What a data export can hold; each is a switch on the export screen */
export const EXPORT_PARTS = ["content", "messages", "characters", "money"] as const;
export type ExportPart = (typeof EXPORT_PARTS)[number];
/** POST /me/export */
export const DataExportRequest = v.object({ parts: v.pipe(v.array(v.picklist(EXPORT_PARTS)), v.minLength(1), v.maxLength(EXPORT_PARTS.length)) });
/** GET /me/export: the export being packed, if any; `email` is where the link is sent when it is done */
export interface DataExportView { id: string; parts: ExportPart[]; status: "pending" | "running"; createdAt: number; email: string | null }

/** GET /me/exports/:id/url: a short-lived link to a data export (subjectId of its export_ready notification) */
export interface ExportDownloadView { url: string; expiresAt: number }

/** Notification categories the account can switch off; notification kinds outside them (exports) always arrive. */
export const NOTIFICATION_PREF_KEYS = ["likes", "replies", "mentions", "follows", "followRequests", "messages", "drama", "system", "newPosts", "characterQueue", "characterPosts", "earnings", "account"] as const;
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
    newPosts: v.boolean(),
  }),
);

export interface ConversationSummary {
  conversationId: string;
  kind: ConversationKind;
  lastSeq: number;
  lastReadSeq: number;
  /** The newest text, or a token for other content: [image] [video] [voice] [post] [contact] [location] [music] [media] [unsent] [system] */
  preview: string;
  updatedAt: number;
  /** The other member of a DM */
  peer: AccountSummary | null;
  /** Group name and avatar */
  title: string;
  avatar: string | null;
  /** Who wrote the newest message (groups) */
  lastSender: AccountSummary | null;
  unread: boolean;
  muted: boolean;
  pinned: boolean;
  /** A message request: someone the account does not follow wrote first and it was not accepted yet */
  request: boolean;
  /**
   * DMs whose newest message is the viewer's: "read" once the other member read it, else "sent". null otherwise, and
   * when either side turned read receipts off (then it stays "sent").
   */
  receipt: "sent" | "read" | null;
}

/** text: the answered message's text, or a content token as in ConversationSummary.preview */
export interface ChatReplyRef { id: string; senderId: string; text: string }

/** A typed place, or one picked from GET /places with its id and coordinates */
export interface ChatPlace { label: string; placeId: string | null; lat: number | null; lng: number | null }

/** A Story a chat message replies to, frozen on the message */
export interface ChatStoryRef { storyId: string; authorId: string; previewUrl: string; nsfw: boolean }

export interface ChatMessageView {
  seq: number;
  id: string;
  senderId: string;
  text: string;
  /** kind: MediaKind of the realtime protocol; a video's url is its HLS playlist, posterUrl its first frame */
  media: Array<{ key: string; kind: number; width: number; height: number; durationMs: number; nsfw: boolean; url: string; posterUrl: string | null }>;
  mediaRemoved: boolean;
  story: ChatStoryRef | null;
  /** The message this one answers, as it was when sent; text is "[unsent]" once that message was unsent */
  replyTo: ChatReplyRef | null;
  /** An account shared as a card; account is null when the reader cannot see it */
  contact: { id: string; account: AccountSummary | null } | null;
  place: ChatPlace | null;
  /** A Story sound shared into the chat; view is null once it was taken down or its owner is hidden from the reader */
  sound: { id: string; view: SoundView | null } | null;
  /** A shared post; view is null when the reader cannot see it (removed, private, blocked) */
  post: { id: string; view: PostView | null } | null;
  mentionIds: string[];
  system: ChatSystemEvent | null;
  unsent: boolean;
  /** Forwarded from another chat */
  forwarded: boolean;
  reactions: ChatReaction[];
  charged: number;
  createdAt: number;
}

/** A member's reaction to a message; emoji is one of CHAT_REACTIONS */
export interface ChatReaction { accountId: string; emoji: string }

/**
 * GET /chat/conversations/:id/messages: newest first; peer is the other member of a DM. readUpTo per member, without
 * the members who turned read receipts off (and only the viewer's own when the viewer did).
 */
export interface ChatHistory {
  messages: ChatMessageView[];
  readUpTo: Record<string, number>;
  peer: AccountSummary | null;
  /** Short URLs of the links in the messages' texts (one map for the page) */
  links?: LinkMap;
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

/** PATCH /accounts/:id/profile */
export const ProfilePatch = v.partial(
  v.object({
    displayName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50)),
    bio: v.pipe(v.string(), v.maxLength(300)),
    avatarKey: v.nullable(v.string()),
    bannerKey: v.nullable(v.string()),
    link: v.nullable(v.pipe(v.string(), v.trim(), v.url(), v.maxLength(200))),
    location: v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(60))),
    isPrivate: v.boolean(),
    nsfwAccount: v.boolean(),
    likesPrivate: v.boolean(),
    locale: v.string(),
    timeZone: TimeZone,
    textFirst: v.boolean(),
    textFirstRate: v.picklist(TEXT_FIRST_RATES),
  }),
);

/** PUT /accounts/:id/username: limited to one change per `account.username_change_days` */
export const ChangeUsername = v.object({ username: Username });

/** GET/PUT /me/content-prefs: NSFW display, muted words (a leading # mutes a topic) and hidden content kinds */
export interface ContentPrefs {
  nsfwDisplay: NsfwDisplay;
  nsfwAllowed: boolean;
  mutedWords: string[];
  hiddenKinds: HiddenKind[];
  /** For you ranks Characters' posts lower */
  preferHumans: boolean;
  /** Topics whose posts For you leaves out */
  notInterestedTopics: string[];
}
export const MAX_MUTED_WORDS = 100;
export const MAX_NOT_INTERESTED_TOPICS = 50;
export const ContentPrefsPatch = v.partial(
  v.object({
    nsfwDisplay: v.picklist(NSFW_DISPLAYS),
    mutedWords: v.pipe(v.array(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50))), v.maxLength(MAX_MUTED_WORDS)),
    hiddenKinds: v.array(v.picklist(HIDDEN_KINDS)),
    preferHumans: v.boolean(),
    notInterestedTopics: v.pipe(v.array(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(51))), v.maxLength(MAX_NOT_INTERESTED_TOPICS)),
  }),
);

/** PUT /me/interests: topics picked in onboarding */
export const SetInterests = v.object({ tags: v.pipe(v.array(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50))), v.maxLength(30)) });

/** GET /me/identities: sign-in methods linked to the account */
export interface IdentityView { provider: "google" | "email"; email: string | null; createdAt: string }

/** POST /me/identities/google: the authorization code from Google's redirect */
export const LinkGoogle = v.object({ code: v.string(), redirectUri: v.pipe(v.string(), v.url()) });
