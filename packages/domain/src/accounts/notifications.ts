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

/** Kinds shown once per item with the number of other accounts that did the same (board Notifications) */
const GROUP_BY_SUBJECT = new Set(["like", "comment_like", "episode_comment_like", "repost"]);
export const notificationGroupedBySubject = (kind: string): boolean => GROUP_BY_SUBJECT.has(kind);

/** Character notices shown once per Character with the number of posts */
const GROUP_BY_ACTOR = new Set(["character_posted", "queue_pending"]);

export interface NotificationRow {
  id: string;
  kind: string;
  actor_id: string;
  subject_id: string;
  created_at: number;
  read: number;
}

/**
 * Folds a page of notifications (newest first) into groups: likes and reposts of one item, and the auto-published or
 * queued posts of one Character. A group keeps its newest row; it is unread when any of its rows is. Groups do not
 * reach across pages.
 */
export function groupNotifications<R extends NotificationRow>(rows: R[]): Array<R & { others: number; count: number }> {
  const out: Array<R & { others: number; count: number; actors: Set<string> }> = [];
  const byKey = new Map<string, (typeof out)[number]>();
  for (const r of rows) {
    const key = GROUP_BY_SUBJECT.has(r.kind) ? `${r.kind}:s:${r.subject_id}` : GROUP_BY_ACTOR.has(r.kind) ? `${r.kind}:a:${r.actor_id}` : null;
    const g = key ? byKey.get(key) : undefined;
    if (g) {
      g.count++;
      g.actors.add(r.actor_id);
      if (!r.read) g.read = 0;
      continue;
    }
    const item = { ...r, others: 0, count: 1, actors: new Set([r.actor_id]) };
    out.push(item);
    if (key) byKey.set(key, item);
  }
  return out.map(({ actors, ...g }) => ({ ...g, others: actors.size - 1 }) as R & { others: number; count: number });
}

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
