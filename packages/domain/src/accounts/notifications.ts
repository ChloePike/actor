import { NOTIFICATION_PREF_KEYS, type NotificationPrefKey, type NotificationPrefs } from "@app/contracts";
import { AppError } from "@app/core";
import { one } from "@app/db";
import type { Ctx } from "../context.ts";

/** Bit positions in accounts.notify_off. Append only: stored masks depend on them. */
const BIT: Record<NotificationPrefKey, number> = {
  likes: 1,
  replies: 2,
  mentions: 4,
  follows: 8,
  followRequests: 16,
  messages: 32,
  drama: 64,
  system: 128,
  newPosts: 256,
  characterQueue: 512,
  characterPosts: 1024,
  earnings: 2048,
  account: 4096,
};

/** Notification kinds (the `notify` job's `kind`) per category; unlisted kinds cannot be switched off. */
const CATEGORY_OF_KIND: Record<string, NotificationPrefKey> = {
  like: "likes",
  comment_like: "likes",
  repost: "likes",
  episode_comment_like: "likes",
  story_reaction: "likes",
  reply: "replies",
  episode_comment: "replies",
  story_answer: "replies",
  mention: "mentions",
  follow: "follows",
  follow_accepted: "follows",
  follow_request: "followRequests",
  episode: "drama",
  // Posts from accounts the person subscribed to with the profile bell
  new_post: "newPosts",
  system: "system",
  media_blocked: "system",
  comment_flagged: "system",
  story_too_long: "system",
  report_actioned: "system",
  nsfw_marked: "system",
  report_dismissed: "system",
  boost_ended: "system",
  creator_approved: "system",
  creator_rejected: "system",
  creator_suspended: "system",
  creator_reinstated: "system",
  payout_sent: "system",
  earnings_restored: "system",
  invite_reward: "system",
  ai_images_ready: "system",
  ai_images_failed: "system",
  ai_images_restored: "system",
  unlock_refunded: "system",
  ai_video_ready: "system",
  ai_video_failed: "system",
  asset_request_failed: "system",
  post_failed: "system",
  // Announcements sent as a push (announcement.push job); they have no in-app notification
  announcement: "system",
  // A push for a chat message (push.send); chat itself is never filtered
  message: "messages",
  // Board SetNotif "My Characters": posts waiting in the content queue, and posts a Character published on its own
  queue_pending: "characterQueue",
  post_flagged: "characterQueue",
  character_posted: "characterPosts",
  tip: "earnings",
  heat_pool_paid: "earnings",
  // Board SetNotif "Account": membership about to end or its renewal charge failed, points too low for a Character's generated media
  membership_expiring: "account",
  membership_payment_failed: "account",
  points_low: "account",
};

/**
 * Notices the hub keeps as one row per group, with a count: likes and reposts of one item (board Notifications), and
 * the auto-published or queued posts of one Character. Null for kinds that stay one row per event.
 */
const GROUP_BY_SUBJECT = new Set(["like", "comment_like", "episode_comment_like", "repost"]);
const GROUP_BY_ACTOR = new Set(["character_posted", "queue_pending"]);
export const notificationGroupKey = (kind: string, actorId: string, subjectId: string): string | null =>
  GROUP_BY_SUBJECT.has(kind) ? `${kind}:s:${subjectId}` : GROUP_BY_ACTOR.has(kind) ? `${kind}:a:${actorId}` : null;
/** Whether a group counts distinct people (shown as "and N others") rather than posts of one Character */
export const notificationGroupsPeople = (kind: string): boolean => GROUP_BY_SUBJECT.has(kind);

/** Off = no unread badge for new chat messages; the conversations themselves are unaffected. */
export const MESSAGES_OFF_BIT = BIT.messages;

export function notificationAllowed(notifyOff: number, kind: string): boolean {
  const category = CATEGORY_OF_KIND[kind];
  return !category || (notifyOff & BIT[category]) === 0;
}

export function prefsFromMask(notifyOff: number): NotificationPrefs {
  return Object.fromEntries(NOTIFICATION_PREF_KEYS.map((k) => [k, (notifyOff & BIT[k]) === 0])) as NotificationPrefs;
}

export async function notificationPrefs(ctx: Ctx, accountId: string): Promise<NotificationPrefs> {
  const r = await one<{ notify_off: number }>(ctx.db.get("core"), "SELECT notify_off FROM accounts WHERE id = ?", accountId);
  if (!r) throw new AppError("not_found");
  return prefsFromMask(r.notify_off);
}

/** Applies a partial change in one statement (no read-modify-write race); returns the stored mask. */
export async function updateNotificationPrefs(ctx: Ctx, accountId: string, patch: Partial<NotificationPrefs>): Promise<number> {
  let off = 0;
  let on = 0;
  for (const k of NOTIFICATION_PREF_KEYS) {
    if (patch[k] === false) off |= BIT[k];
    else if (patch[k] === true) on |= BIT[k];
  }
  const r = await one<{ notify_off: number }>(
    ctx.db.get("core"),
    "UPDATE accounts SET notify_off = (notify_off | ?1) & ~?2 WHERE id = ?3 RETURNING notify_off",
    off, on, accountId,
  );
  if (!r) throw new AppError("not_found");
  return r.notify_off;
}
