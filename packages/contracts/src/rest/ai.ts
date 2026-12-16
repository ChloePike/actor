import * as v from "valibot";

/** AI creation tools of the composer (spec "AI creation tools"): image and video generation and copywriting help. */

export const AI_ASPECTS = ["1:1", "4:5", "9:16", "16:9"] as const;
export type AiAspect = (typeof AI_ASPECTS)[number];
export const AI_IMAGE_COUNTS = [1, 2, 4] as const;
export const AI_PROMPT_MAX = 300;
/** Video lengths one can ask for; pointsPerVideo buys the first, longer ones cost in proportion */
export const AI_VIDEO_SECONDS = [5, 10] as const;
export const videoPrice = (pointsPerVideo: number, seconds: number) => Math.ceil((pointsPerVideo * seconds) / AI_VIDEO_SECONDS[0]);

/**
 * POST /ai/images: generate pictures from a prompt, optionally in the look of a Character the viewer runs (its
 * reference pictures and style lock) and from one of the viewer's own scanned pictures (`sourceKey`, image-to-image).
 * Charged up front (count x pointsPerImage); failed pictures are refunded.
 */
export const AiImageRequest = v.object({
  prompt: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(AI_PROMPT_MAX)),
  characterId: v.optional(v.string()),
  sourceKey: v.optional(v.string()),
  aspect: v.picklist(AI_ASPECTS),
  count: v.picklist(AI_IMAGE_COUNTS),
  nsfw: v.optional(v.boolean(), false),
});

/**
 * POST /ai/videos: one short video. It starts from `sourceKey` (one of the viewer's own scanned pictures) or else from
 * a picture generated first at `aspect`, in the look of `characterId` when given. Charged up front
 * (pointsPerVideo), refunded when it fails. GET /ai/images/:id and the library serve it like pictures.
 */
export const AiVideoRequest = v.object({
  prompt: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(AI_PROMPT_MAX)),
  characterId: v.optional(v.string()),
  sourceKey: v.optional(v.string()),
  aspect: v.picklist(AI_ASPECTS),
  nsfw: v.optional(v.boolean(), false),
  /** Length; without it the configured default (creation.video.seconds) at pointsPerVideo */
  seconds: v.optional(v.picklist(AI_VIDEO_SECONDS)),
});

/** POST /ai/looks/:characterId: candidate reference pictures for a Character from a description; its owner pays */
export const AiLookRequest = v.object({
  description: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(AI_PROMPT_MAX)),
  count: v.picklist(AI_IMAGE_COUNTS),
});

/**
 * POST /ai/avatars: an avatar for a Character that is still being created (the creation wizard), from a description.
 * Paid like a look candidate (AiLookInfo from GET /ai/avatars/info); the picture is the viewer's own scanned upload,
 * so it goes in as the new Character's avatarKey. Polled with GET /ai/images/:id.
 */
export const AiAvatarRequest = v.object({
  description: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(AI_PROMPT_MAX)),
  nsfw: v.optional(v.boolean(), false),
});

/** GET /ai/images/info: the prices and the viewer's balance */
export interface AiImageInfo {
  pointsPerImage: number;
  pointsPerVideo: number;
  balance: number;
}

/** GET /ai/looks/:characterId/info and GET /ai/avatars/info: the price per candidate picture and the owner's balance */
export interface AiLookInfo {
  pointsPerImage: number;
  balance: number;
}

export type AiGenerationStatus = "pending" | "running" | "done" | "failed" | "cancelled";
export type AiGenerationKind = "image" | "video" | "look";

/**
 * A generated picture or video, stored as the viewer's own upload: usable in a post or as a Story library pick until
 * used. A video is usable once transcoded (`ready`).
 */
export interface AiImageItem {
  key: string;
  kind: "image" | "video";
  url: string;
  width: number;
  height: number;
  durationMs: number | null;
  /** A video's still: its transcoded poster, or the picture it started from until then */
  posterUrl: string | null;
  /** Already taken by a post, Story or message */
  used: boolean;
  ready: boolean;
}

/** GET /ai/images/:id */
export interface AiGenerationView {
  id: string;
  kind: AiGenerationKind;
  status: AiGenerationStatus;
  prompt: string;
  characterId: string | null;
  /** The viewer's picture it started from */
  source: { key: string; url: string } | null;
  aspect: AiAspect;
  count: number;
  /** A video's requested length; null for the default */
  seconds: number | null;
  nsfw: boolean;
  /** Points charged at the start */
  points: number;
  /** Points returned for pictures that failed, or for all of them on cancel */
  refunded: number;
  items: AiImageItem[];
  createdAt: number;
}

/** GET /ai/library?character=<id>|none&q=: finished picture and video generations, newest first */
export const AiLibraryQuery = v.object({
  character: v.optional(v.string()),
  q: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(50))),
});

/** GET /ai/sources: the viewer's own scanned pictures, newest first, to start a generation from */
export interface AiSourceView {
  key: string;
  url: string;
  width: number;
  height: number;
}

export const AI_COPY_ACTIONS = ["rewrite", "expand", "shorten", "hashtags"] as const;
export type AiCopyAction = (typeof AI_COPY_ACTIONS)[number];

/** POST /ai/copy: a suggestion for the draft; nothing is stored */
export const AiCopyRequest = v.object({
  text: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2000)),
  action: v.picklist(AI_COPY_ACTIONS),
});

/** `text` for rewrite / expand / shorten, `hashtags` (without "#") for hashtags */
export interface AiCopyResult {
  text: string | null;
  hashtags: string[];
}
