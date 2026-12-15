import * as v from "valibot";
import type { AccountSummary } from "./common.ts";
import { Username } from "./common.ts";
import type { MediaView } from "./content.ts";

export const CHARACTER_STYLES = ["brief", "chatty", "snarky", "gentle", "emoji"] as const;
export type CharacterStyle = (typeof CHARACTER_STYLES)[number];

/** Comment behaviour: off, passive (replies to comments on its posts and to mentions), proactive (Blue) */
export const COMMENT_LEVELS = ["off", "passive", "proactive"] as const;
export type CommentLevel = (typeof COMMENT_LEVELS)[number];

/** self: the Character produces content automatically; agency: the operator publishes by hand */
export type PublishMode = "self" | "agency";

export type AgencyRole = "manager" | "editor";

const Persona = v.pipe(v.string(), v.minLength(1), v.maxLength(8000));
const Greeting = v.pipe(v.string(), v.maxLength(1000));
const Styles = v.pipe(v.array(v.picklist(CHARACTER_STYLES)), v.maxLength(CHARACTER_STYLES.length));
const Topics = v.pipe(v.array(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(20))), v.maxLength(10));
const Appearance = v.pipe(v.string(), v.maxLength(300));
const Mode = v.picklist(["self", "agency"]);

export const CreateCharacter = v.object({
  username: Username,
  displayName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50)),
  bio: v.optional(v.pipe(v.string(), v.maxLength(300)), ""),
  persona: Persona,
  greeting: v.optional(Greeting, ""),
  avatarKey: v.optional(v.string()),
  nsfw: v.optional(v.boolean(), false),
  publishMode: v.optional(Mode, "self"),
  /** Hold generated posts for the operator's approval; off by default, since every generated post is AI-checked */
  review: v.optional(v.boolean(), false),
});

/** PATCH /characters/:id. Tier limits are checked only for values that change. */
export const UpdateCharacter = v.partial(
  v.object({
    displayName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50)),
    bio: v.pipe(v.string(), v.maxLength(300)),
    avatarKey: v.nullable(v.string()),
    bannerKey: v.nullable(v.string()),
    persona: Persona,
    greeting: Greeting,
    style: Styles,
    topics: Topics,
    appearance: Appearance,
    nsfw: v.boolean(),
    publishMode: Mode,
    review: v.boolean(),
    comments: v.picklist(COMMENT_LEVELS),
    autopost: v.object({
      postsPerDay: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(24)),
      story: v.boolean(),
    }),
  }),
);
export type UpdateCharacterInput = v.InferOutput<typeof UpdateCharacter>;

export interface CharacterSchedule {
  postsPerDay: number;
  story: boolean;
}

/** GET /characters/:id */
export interface CharacterSettings {
  account: AccountSummary;
  bio: string;
  banner: string | null;
  persona: string;
  greeting: string;
  style: CharacterStyle[];
  topics: string[];
  appearance: string;
  nsfw: boolean;
  publishMode: PublishMode;
  review: boolean;
  comments: CommentLevel;
  autopost: CharacterSchedule;
  reviewStatus: "pending" | "approved" | "rejected";
  /** Entitlements of the owner's tier, which bound the schedule and comment level */
  limits: { autoPostsPerDay: number; autoStory: boolean; proactiveComments: boolean };
  /** Generated drafts waiting for approval */
  pending: number;
  /** The viewer may change settings (owner or manager); editors only work the queue */
  canConfigure: boolean;
}

/** GET /me/characters: Characters the viewer owns or manages through an agency */
export interface StudioCharacter {
  account: AccountSummary;
  publishMode: PublishMode;
  review: boolean;
  pending: number;
  /** null when the viewer owns it */
  role: AgencyRole | null;
}

export const QUEUE_TABS = ["pending", "scheduled", "published", "drafts"] as const;
export type QueueTab = (typeof QUEUE_TABS)[number];

/** GET /characters/queue */
export interface QueueItem {
  id: string;
  author: AccountSummary;
  text: string;
  media: MediaView[];
  nsfw: boolean;
  status: "scheduled" | "draft" | "published";
  /** Generated draft waiting for approval */
  review: boolean;
  /** AI check of a generated draft: in progress, or blocked with the labels that crossed their thresholds */
  ai: { status: "pending" | "flagged"; labels: string[] } | null;
  /** Planned time (pending, scheduled), publish time (published), or null for an unscheduled draft */
  publishAt: string | null;
}

export const UpdateQueuedPost = v.partial(
  v.object({
    text: v.pipe(v.string(), v.maxLength(2000)),
    nsfw: v.boolean(),
    /** ISO time; null clears the plan (scheduled posts go back to drafts) */
    publishAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
  }),
);

export const InviteMember = v.object({ username: Username, role: v.picklist(["manager", "editor"]) });

/** GET /me/agency/members */
export interface AgencyMember {
  account: AccountSummary;
  role: AgencyRole;
  accepted: boolean;
}

/** GET /me/agency/invites */
export interface AgencyInvite {
  agency: AccountSummary;
  role: AgencyRole;
}

/**
 * POST /characters/:id/conversations/:conversationId/messages: the owner (or a manager) writes as the Character.
 * The Character's AI stays quiet in that chat while they are active. List and history reuse ConversationSummary and
 * ChatHistory (GET /characters/:id/conversations, GET .../messages), read as the Character.
 */
export const CharacterChatMessage = v.pipe(
  v.object({
    text: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(1000)), ""),
    /**
     * Images uploaded as the Character (POST /characters/:id/uploads). They are claimed and scanned like any chat
     * image; a blocked one is removed from the message.
     */
    media: v.optional(v.pipe(v.array(v.object({ key: v.string(), width: v.number(), height: v.number() })), v.maxLength(4)), []),
    /** Idempotency key of the chat message */
    clientId: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  }),
  v.check((m) => m.text.length > 0 || m.media.length > 0, "text or media"),
);

/**
 * POST /characters/:id/uploads: an image for the Character's chats, or a video for its asset library, uploaded
 * straight to storage like /me/uploads
 */
export const CharacterUpload = v.object({ contentType: v.string(), bytes: v.pipe(v.number(), v.integer(), v.minValue(1)), kind: v.optional(v.picklist(["image", "video"]), "image") });

export interface CharacterChatSent { messageId: string; seq: number; createdAt: number }
