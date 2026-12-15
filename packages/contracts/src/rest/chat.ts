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
}

/** GET /chat/search?q= and GET /chat/conversations/:id/search?q= */
export interface ChatSearchMessage { id: string; seq: number; senderId: string; text: string; createdAt: number }
export interface ChatSearchHit { conversation: ConversationSummary; messages: ChatSearchMessage[] }

/** GET/PUT /me/messaging-privacy */
export const DM_POLICIES = ["everyone", "following", "nobody"] as const;
export type DmPolicy = (typeof DM_POLICIES)[number];
export interface MessagingPrivacy { dmPolicy: DmPolicy; showOnline: boolean }
export const MessagingPrivacyPatch = v.partial(v.object({ dmPolicy: v.picklist(DM_POLICIES), showOnline: v.boolean() }));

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
 * Character's asset library, matched by `hint`, never one the person already got. maxPricePoints guards a price change.
 */
export const AssetRequest = v.object({
  characterId: v.string(),
  kind: v.picklist(["image", "video"]),
  hint: v.pipe(v.string(), v.trim(), v.maxLength(100)),
  maxPricePoints: v.pipe(v.number(), v.integer(), v.minValue(0)),
});
/**
 * Sent from the library: the message id and the points charged. Nothing fit and the Character can have a new photo
 * made (202): `generating`, no message yet and nothing charged; the price is charged once the photo is sent.
 */
export interface AssetRequestResult { messageId: string | null; charged: number; generating?: boolean }
/** GET /chat/asset-prices: points per asset sent on request (0 = free) */
export interface AssetPrices { image: number; video: number }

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
