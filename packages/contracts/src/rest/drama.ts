import * as v from "valibot";
import type { AccountSummary } from "./common.ts";

/**
 * Pricing is chosen by the creator. `freeForTippers`: anyone who has ever tipped the series owner or its lead
 * Character watches every episode without unlocking.
 */
export const DramaPricing = v.variant("mode", [
  v.object({ mode: v.literal("free") }),
  v.object({
    mode: v.literal("per_episode"),
    freeEpisodes: v.pipe(v.number(), v.integer(), v.minValue(0)),
    pricePerEpisode: v.pipe(v.number(), v.integer(), v.minValue(1)),
    freeForTippers: v.optional(v.boolean()),
  }),
  v.object({ mode: v.literal("series_only"), seriesPrice: v.pipe(v.number(), v.integer(), v.minValue(1)), freeForTippers: v.optional(v.boolean()) }),
]);
export type DramaPricing = v.InferOutput<typeof DramaPricing>;

/** Update cadence shown when a viewer has caught up and no episode is scheduled */
export const DramaCadence = v.picklist(["daily", "twice_weekly", "weekly", "irregular"]);
export type DramaCadence = v.InferOutput<typeof DramaCadence>;

export const UpsertSeries = v.object({
  title: v.pipe(v.string(), v.minLength(1), v.maxLength(60)),
  synopsis: v.pipe(v.string(), v.maxLength(500)),
  leadCharacterId: v.string(),
  supportingCharacterIds: v.optional(v.array(v.string()), []),
  coverKey: v.optional(v.string()),
  nsfw: v.optional(v.boolean(), false),
  pricing: DramaPricing,
  cadence: v.optional(DramaCadence),
});

/** Studio settings of an existing series; omitted fields stay as they are, a null cadence clears it */
export const SeriesSettings = v.object({
  pricing: v.optional(DramaPricing),
  cadence: v.optional(v.nullable(DramaCadence)),
});

export type SeriesStatus = "draft" | "ongoing" | "completed" | "removed";

/** A series in the owner's studio list ("My dramas") */
export interface StudioSeries {
  id: string;
  title: string;
  cover: string | null;
  lead: { id: string; username: string; displayName: string };
  status: SeriesStatus;
  episodes: number;
  pricing: DramaPricing;
  cadence: DramaCadence | null;
}

/** Called by the external studio (authorized via OIDC) to deliver a finished episode */
export const IngestEpisode = v.object({
  seriesId: v.string(),
  index: v.pipe(v.number(), v.integer(), v.minValue(1)),
  title: v.pipe(v.string(), v.maxLength(80)),
  /** Key of the source file uploaded to R2 via a presigned URL; transcoding runs asynchronously in a container */
  sourceKey: v.string(),
  durationMs: v.number(),
  publishAt: v.optional(v.pipe(v.string(), v.isoTimestamp())),
});

/** Viewer-independent series data (rankings, cacheable) */
export interface SeriesCard {
  id: string;
  title: string;
  synopsis: string;
  cover: string | null;
  lead: { id: string; username: string; displayName: string };
  episodes: number;
  pricing: DramaPricing;
  nsfw: boolean;
}

export interface SeriesView extends SeriesCard {
  following: boolean;
}

export interface EpisodeView {
  id: string;
  idx: number;
  title: string;
  locked: boolean;
  price: number;
  /** Signed, short-lived HLS playlist URL; null while locked */
  hls: string | null;
  poster: string | null;
  likes: number;
  comments: number;
  /** false for signed-out viewers */
  liked: boolean;
}

/** One card of the vertical "For you" feed: an episode with its series and lead Character */
export interface DramaFeedItem {
  series: SeriesView;
  lead: AccountSummary;
  episode: EpisodeView;
  /** The series owner is in the creator program, so episodes can be tipped */
  tippable: boolean;
}

export interface SeriesDetail extends SeriesView {
  episodeList: EpisodeView[];
  cadence: DramaCadence | null;
  /** Earliest episode transcoded and scheduled but not yet published */
  nextEpisode: { idx: number; at: number } | null;
  tippable: boolean;
  /** The pricing is free for tippers and the viewer has tipped, so every episode is open to them */
  tipperFree: boolean;
}

export const EpisodeComment = v.object({ text: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(280)) });

export interface EpisodeCommentView {
  id: string;
  author: AccountSummary;
  text: string;
  createdAt: number;
  /** The viewer wrote it (and may delete it) */
  mine: boolean;
  likes: number;
  /** false for signed-out viewers */
  liked: boolean;
}

/** GET /drama/comments/:id/target: where an episode comment lives, for notifications that name only the comment */
export interface EpisodeCommentTarget { seriesId: string; idx: number }

/** Tips on episodes go to the series owner, who must be in the creator program */
export const EpisodeTip = v.object({ points: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100_000)), note: v.optional(v.pipe(v.string(), v.maxLength(140))) });
