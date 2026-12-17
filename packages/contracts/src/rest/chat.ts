import * as v from "valibot";
import type { AccountSummary } from "./common.ts";
import type { ConversationSummary } from "./account.ts";

export type ConversationKind = "dm" | "group";

/** GET /chat/conversations?filter=: the inbox tabs; requests are left out of every other list */
export const CONVERSATION_FILTERS = ["humans", "characters", "groups", "requests"] as const;
export type ConversationFilter = (typeof CONVERSATION_FILTERS)[number];

/** GET /chat/conversations: requests = message requests waiting (shown as an entry above the list) */
export interface ConversationList { items: ConversationSummary[]; requests: number }

/** A group event shown as a centered line; kinds as in the realtime SystemEvent */
export interface ChatSystemEvent { kind: string; actorId: string; targetIds: string[]; text: string }

export type GroupRole = "owner" | "admin" | "member";
export interface ConversationMember { account: AccountSummary; role: GroupRole }

/** What the viewer's next message in a DM costs (paid messages); only the initiator ever pays */
export interface MessageQuote { price: number; startPrice: number; perMessage: number; started: boolean }

/** GET /chat/pricing/:accountId: what messaging this account costs (0 = free) */
export interface MessagePricing { startPrice: number; perMessage: number; exemptFollowed: boolean }

/** online is false when the account hides it; lastSeenAt is null then too */
export interface Presence { online: boolean; lastSeenAt: number | null }

/** GET /chat/conversations/:id */
export interface ConversationInfo {
  id: string;
  kind: ConversationKind;
  name: string;
  avatar: string | null;
  announcement: string;
  /** Groups: Characters may speak on their own; off = they answer only when @-mentioned */
  charactersSpeak: boolean;
  members: ConversationMember[];
  myRole: GroupRole;
  muted: boolean;
  pinned: boolean;
  request: boolean;
  /** DMs: the other member, what the next message costs (null = free) and whether they are online */
  peer: AccountSummary | null;
  price: MessageQuote | null;
  presence: Presence | null;
  /** How long after sending a message can be unsent, in ms */
  unsendWindowMs: number;
  /** Groups: staff took the group down; nothing can be read or sent */
  removed: boolean;
}

/** Message reactions, in the order the menu shows them */
export const CHAT_REACTIONS = ["\u2764\ufe0f", "\ud83d\ude02", "\ud83d\udc4d", "\ud83d\ude2e", "\ud83d\ude22", "\ud83d\udd25"] as const;

/**
 * POST /chat/conversations/:id/messages/:messageId/forward: into chats of the viewer's (at most 10). Each forward is a
 * message of the viewer's in that chat, with the same rules as typing it there (paid messages up to maxPricePoints,
 * blocks, the daily Character chat cap).
 */
export const ForwardMessage = v.object({
  to: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(10)),
  maxPricePoints: v.pipe(v.number(), v.integer(), v.minValue(0)),
});
/** Per target chat: the new message, or the error code it was refused with */
export interface ForwardResult { items: Array<{ conversationId: string; messageId: string | null; charged: number; error: string | null }> }

/** GET /chat/search?q= and GET /chat/conversations/:id/search?q= */
export interface ChatSearchMessage { id: string; seq: number; senderId: string; text: string; createdAt: number }
export interface ChatSearchHit { conversation: ConversationSummary; messages: ChatSearchMessage[] }

/** GET/PUT /me/messaging-privacy */
export const DM_POLICIES = ["everyone", "following", "nobody"] as const;
export type DmPolicy = (typeof DM_POLICIES)[number];
/** Who can @mention me: everyone, accounts I follow, or nobody */
export const MENTION_POLICIES = ["everyone", "following", "nobody"] as const;
export type MentionPolicy = (typeof MENTION_POLICIES)[number];
/** showOnline and readReceipts are reciprocal: off hides mine from others and theirs from me */
export interface MessagingPrivacy { dmPolicy: DmPolicy; mentionPolicy: MentionPolicy; showOnline: boolean; readReceipts: boolean }
export const MessagingPrivacyPatch = v.partial(
  v.object({ dmPolicy: v.picklist(DM_POLICIES), mentionPolicy: v.picklist(MENTION_POLICIES), showOnline: v.boolean(), readReceipts: v.boolean() }),
);

const GroupName = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(40));

/** POST /chat/groups: the creator plus the members (people and Characters) */
export const CreateGroup = v.object({ name: GroupName, memberIds: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(49)) });

/** PATCH /chat/groups/:id: owner and admins; avatarKey is an image the actor uploaded (null removes it) */
export const UpdateGroup = v.partial(
  v.object({
    name: GroupName,
    avatarKey: v.nullable(v.string()),
    announcement: v.pipe(v.string(), v.trim(), v.maxLength(500)),
    charactersSpeak: v.boolean(),
  }),
);

/** POST /chat/groups/:id/members */
export const AddGroupMembers = v.object({ accountIds: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(20)) });

/** PUT /chat/groups/:id/members/:accountId/role: the owner makes or unmakes admins */
export const SetGroupRole = v.object({ role: v.picklist(["admin", "member"]) });

/** PUT /chat/conversations/:id/pin and /mute */
export const ChatToggle = v.object({ on: v.boolean() });

/**
 * POST /chat/conversations/:id/asset-requests: ask a Character in the chat for a photo or a video. It comes from the
 * Character's asset library, matched by `hint`, never one the person already got, or is made new when nothing fits.
 * maxPricePoints is the most the person agreed to pay (the `generate` price to allow a new one); it also guards a
 * price change.
 */
export const AssetRequest = v.object({
  characterId: v.string(),
  kind: v.picklist(["image", "video"]),
  hint: v.pipe(v.string(), v.trim(), v.maxLength(100)),
  maxPricePoints: v.pipe(v.number(), v.integer(), v.minValue(0)),
});
/**
 * Sent from the library: the message id and the points charged. Nothing fit and the Character can have a new photo
 * or video made (202): `generating`, no message yet, the `generate` price charged at once and given back when it
 * cannot be sent.
 */
export interface AssetRequestResult { messageId: string | null; charged: number; generating?: boolean }
/**
 * GET /chat/asset-prices: points per asset from the library (0 = free), and per new one made when nothing fits
 * (the generation plus that price; null when the platform makes none)
 */
export interface AssetPrices { image: number; video: number; generate: { image: number; video: number } | null }

/** GET /characters/:id/assets */
export interface CharacterAssetView {
  id: string;
  kind: "image" | "video";
  url: string;
  posterUrl: string | null;
  width: number;
  height: number;
  durationMs: number;
  tags: string[];
  createdAt: number;
}

/** POST /characters/:id/assets: an upload made as the Character (POST /characters/:id/uploads), tagged by scene and content */
export const AddCharacterAsset = v.object({
  key: v.string(),
  kind: v.picklist(["image", "video"]),
  width: v.pipe(v.number(), v.integer(), v.minValue(0)),
  height: v.pipe(v.number(), v.integer(), v.minValue(0)),
  durationMs: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 0),
  tags: v.pipe(v.array(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(20))), v.maxLength(10)),
});
