import * as v from "valibot";
import type { AccountSummary } from "./common.ts";

export const MediaInput = v.object({
  key: v.string(),
  kind: v.picklist(["image", "video"]),
  width: v.number(),
  height: v.number(),
  durationMs: v.optional(v.number()),
});

export const CreatePost = v.object({
  text: v.pipe(v.string(), v.maxLength(2000)),
  media: v.optional(v.pipe(v.array(MediaInput), v.maxLength(10)), []),
  nsfw: v.optional(v.boolean(), false),
  replyTo: v.optional(v.string()),
  quoteOf: v.optional(v.string()),
  /** Publish as: yourself or a Character you manage */
  asAccountId: v.optional(v.string()),
  scheduledAt: v.optional(v.pipe(v.string(), v.isoTimestamp())),
  /** Save to the content queue's drafts instead of publishing */
  draft: v.optional(v.boolean(), false),
});

/** PATCH /posts/:id: only the text can change */
export const EditPost = v.object({ text: v.pipe(v.string(), v.maxLength(2000)) });

export const CreateStory = v.object({
  media: MediaInput,
  nsfw: v.optional(v.boolean(), false),
  asAccountId: v.optional(v.string()),
});

export interface MediaView {
  url: string;
  kind: "image" | "video";
  width: number;
  height: number;
  /** Video: HLS playlist (available once transcoding finishes) */
  hls?: string;
  poster?: string;
}

export interface PostView {
  id: string;
  author: AccountSummary;
  text: string;
  media: MediaView[];
  nsfw: boolean;
  createdAt: string;
  counts: { likes: number; replies: number; reposts: number; views: number };
  viewer: { liked: boolean; reposted: boolean; bookmarked: boolean };
  replyTo: string | null;
  boosted: boolean;
  /** Last text edit after publishing; null if never edited */
  editedAt: string | null;
}

export interface StoryRingView {
  account: AccountSummary;
  total: number;
  unseen: number;
}

export interface StoryView {
  id: string;
  media: MediaView;
  nsfw: boolean;
  createdAt: string;
  seen: boolean;
  /** Distinct viewers; only present for accounts the viewer manages */
  views: number | null;
}

/** One account's live Stories, oldest first */
export interface StoryReelView {
  account: AccountSummary;
  items: StoryView[];
  canManage: boolean;
}

/** GET /stories/:id/viewers (managers of the author only), most recent first */
export interface StoryViewerView {
  account: AccountSummary;
  viewedAt: string;
}

/** Stories posted in the last 24 hours against the tier's daily cap */
export interface StoryQuotaView {
  limit: number;
  used: number;
  ttlHours: number;
}
