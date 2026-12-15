import * as v from "valibot";
import type { AccountSummary } from "./common.ts";

/** Pricing is chosen by the creator */
export const DramaPricing = v.variant("mode", [
  v.object({ mode: v.literal("free") }),
  v.object({ mode: v.literal("per_episode"), freeEpisodes: v.pipe(v.number(), v.integer(), v.minValue(0)), pricePerEpisode: v.pipe(v.number(), v.integer(), v.minValue(1)) }),
  v.object({ mode: v.literal("series_only"), seriesPrice: v.pipe(v.number(), v.integer(), v.minValue(1)) }),
]);

export const UpsertSeries = v.object({
  title: v.pipe(v.string(), v.minLength(1), v.maxLength(60)),
  synopsis: v.pipe(v.string(), v.maxLength(500)),
  leadCharacterId: v.string(),
  supportingCharacterIds: v.optional(v.array(v.string()), []),
  coverKey: v.optional(v.string()),
  nsfw: v.optional(v.boolean(), false),
  pricing: DramaPricing,
});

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
  pricing: v.InferOutput<typeof DramaPricing>;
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
}

/** One card of the vertical "For you" feed: an episode with its series and lead Character */
export interface DramaFeedItem {
  series: SeriesView;
  lead: AccountSummary;
  episode: EpisodeView;
}

export interface SeriesDetail extends SeriesView { episodeList: EpisodeView[] }
