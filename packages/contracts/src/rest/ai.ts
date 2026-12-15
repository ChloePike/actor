import * as v from "valibot";

/** AI creation tools of the composer (spec "AI creation tools"): image generation and copywriting help. */

export const AI_ASPECTS = ["1:1", "4:5", "9:16", "16:9"] as const;
export type AiAspect = (typeof AI_ASPECTS)[number];
export const AI_IMAGE_COUNTS = [1, 2, 4] as const;
export const AI_PROMPT_MAX = 300;

/**
 * POST /ai/images: generate pictures from a prompt, optionally in the look of a Character the viewer runs (its
 * reference pictures and style lock). Charged up front (count x pointsPerImage); failed pictures are refunded.
 */
export const AiImageRequest = v.object({
  prompt: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(AI_PROMPT_MAX)),
  characterId: v.optional(v.string()),
  aspect: v.picklist(AI_ASPECTS),
  count: v.picklist(AI_IMAGE_COUNTS),
  nsfw: v.optional(v.boolean(), false),
});

/** GET /ai/images/info: the price per picture and the viewer's balance */
export interface AiImageInfo {
  pointsPerImage: number;
  balance: number;
}

export type AiGenerationStatus = "pending" | "running" | "done" | "failed" | "cancelled";

/** A generated picture, stored as the viewer's own upload: usable as a post image or a Story library pick until used */
export interface AiImageItem {
  key: string;
  url: string;
  width: number;
  height: number;
  /** Already taken by a post, Story or message */
  used: boolean;
}

/** GET /ai/images/:id */
export interface AiGenerationView {
  id: string;
  status: AiGenerationStatus;
  prompt: string;
  characterId: string | null;
  aspect: AiAspect;
  count: number;
  nsfw: boolean;
  /** Points charged at the start */
  points: number;
  /** Points returned for pictures that failed, or for all of them on cancel */
  refunded: number;
  items: AiImageItem[];
  createdAt: number;
}

/** GET /ai/library?character=<id>|none&q=: finished generations, newest first */
export const AiLibraryQuery = v.object({
  character: v.optional(v.string()),
  q: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(50))),
});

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
