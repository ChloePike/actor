import * as v from "valibot";
import type { AccountSummary } from "./common.ts";
import type { LinkMap } from "./links.ts";

/**
 * Pricing is chosen by the creator. `freeForTippers`: anyone who has ever tipped the series owner or its lead
 * Character watches every episode without unlocking. Per-episode pricing with a `seriesPrice` also sells the whole
 * series (episodes published so far and later ones) in one unlock. Prices are checked against DramaPriceBounds.
 */
export const DramaPricing = v.variant("mode", [
  v.object({ mode: v.literal("free") }),
  v.object({
    mode: v.literal("per_episode"),
    freeEpisodes: v.pipe(v.number(), v.integer(), v.minValue(0)),
    pricePerEpisode: v.pipe(v.number(), v.integer(), v.minValue(1)),
    seriesPrice: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
    freeForTippers: v.optional(v.boolean()),
  }),
  v.object({ mode: v.literal("series_only"), seriesPrice: v.pipe(v.number(), v.integer(), v.minValue(1)), freeForTippers: v.optional(v.boolean()) }),
]);
export type DramaPricing = v.InferOutput<typeof DramaPricing>;

/** Update cadence shown when a viewer has caught up and no episode is scheduled */
export const DramaCadence = v.picklist(["daily", "twice_weekly", "weekly", "irregular"]);
export type DramaCadence = v.InferOutput<typeof DramaCadence>;

/**
 * Admin bounds on creator pricing (config "drama.pricing_bounds"), enforced whenever pricing is saved.
 * maxFreeEpisodes null = no limit; 0 = charging starts at episode 1.
 */
export interface DramaPriceBounds {
  episodePrice: { min: number; max: number };
  seriesPrice: { min: number; max: number };
  maxFreeEpisodes: number | null;
}

export const DRAMA_GENRES = ["suspense", "urban", "slice_of_life", "romance", "fantasy"] as const;
export const DramaGenre = v.picklist(DRAMA_GENRES);
export type DramaGenre = v.InferOutput<typeof DramaGenre>;

/** Statuses the owner sets; "removed" only comes from a takedown */
export const OwnerSeriesStatus = v.picklist(["draft", "ongoing", "completed"]);

/**
 * POST /drama/series creates, PUT /drama/series/:id edits. The lead Character is fixed after creation. On edit an
 * omitted coverKey keeps the cover and an omitted status
 * keeps the status (a new series starts ongoing).
 */
export const UpsertSeries = v.object({
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60)),
  synopsis: v.pipe(v.string(), v.maxLength(500)),
  leadCharacterId: v.string(),
  supportingCharacterIds: v.optional(v.pipe(v.array(v.string()), v.maxLength(10)), []),
  coverKey: v.optional(v.string()),
  nsfw: v.optional(v.boolean(), false),
  pricing: DramaPricing,
  cadence: v.optional(v.nullable(DramaCadence)),
  genre: v.optional(v.nullable(DramaGenre)),
  plannedEpisodes: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(999)))),
  status: v.optional(OwnerSeriesStatus),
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
  /** Published episodes */
  episodes: number;
  /** Delivered episodes that are not taken down, published or not */
  delivered: number;
  plannedEpisodes: number | null;
  pricing: DramaPricing;
  cadence: DramaCadence | null;
  /** Earliest scheduled publish time */
  nextEpisodeAt: number | null;
  /** Supporting Characters */
  supporting: number;
  /** Net points the owner earned from this series' unlocks this UTC month, refunds taken back */
  monthEarnings: number;
}

/** GET /drama/studio/series/:id: every editable field of a series the viewer owns */
export interface StudioSeriesDetail {
  id: string;
  title: string;
  synopsis: string;
  cover: string | null;
  lead: AccountSummary;
  supporting: AccountSummary[];
  genre: DramaGenre | null;
  plannedEpisodes: number | null;
  cadence: DramaCadence | null;
  pricing: DramaPricing;
  nsfw: boolean;
  status: SeriesStatus;
  episodes: number;
}

export type EpisodeStatus = "processing" | "ready" | "failed" | "published" | "removed";

/**
 * An episode in the studio. "ready" with publishAt null is held: delivered and transcoded, waiting for the owner
 * to schedule or publish it.
 */
export interface StudioEpisode {
  id: string;
  idx: number;
  title: string;
  status: EpisodeStatus;
  publishAt: number | null;
  durationMs: number;
  poster: string | null;
  views: number;
  likes: number;
  comments: number;
  /** Open per-episode unlocks (whole-series unlocks are counted on the series) */
  unlocks: number;
  /** Locked under the current pricing for viewers who have not unlocked it */
  paid: boolean;
  createdAt: number;
}

export interface StudioEpisodes {
  items: StudioEpisode[];
  /** Open whole-series unlocks */
  seriesUnlocks: number;
}

/**
 * Owner actions on a delivered episode. schedule: publish at a future time (processing or held episodes);
 * publish: now; unpublish: back to held, refused while it has buyers; remove: take down (buyers are refunded) or,
 * for an episode that never got transcoded, discard it so the studio can deliver that number again; retry: transcode
 * a failed episode again; rename: fix the title.
 */
export const StudioEpisodeAction = v.variant("action", [
  v.object({ action: v.literal("schedule"), at: v.pipe(v.number(), v.integer()) }),
  v.object({ action: v.literal("publish") }),
  v.object({ action: v.literal("unpublish") }),
  v.object({ action: v.literal("remove") }),
  v.object({ action: v.literal("retry") }),
  v.object({ action: v.literal("rename"), title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)) }),
]);
export type StudioEpisodeAction = v.InferOutput<typeof StudioEpisodeAction>;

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

/** GET /drama/shelf: the theater ranking, optionally one genre */
export const ShelfQuery = v.object({ genre: v.optional(DramaGenre), cursor: v.optional(v.string()) });

/** Viewer-independent series data (rankings, cacheable) */
export interface SeriesCard {
  id: string;
  title: string;
  synopsis: string;
  cover: string | null;
  lead: { id: string; username: string; displayName: string };
  /** Published episodes */
  episodes: number;
  plannedEpisodes: number | null;
  genre: DramaGenre | null;
  status: SeriesStatus;
  /** Episode plays, all time */
  views: number;
  pricing: DramaPricing;
  nsfw: boolean;
}

export interface SeriesView extends SeriesCard {
  following: boolean;
}

/** GET /search/episodes: an episode whose title holds the query (board DramaSearch "which episode mentions x") */
export interface EpisodeSearchHit {
  id: string;
  idx: number;
  title: string;
  poster: string | null;
  views: number;
  /** Free to watch under the series pricing (no unlock needed for anyone) */
  free: boolean;
  series: SeriesCard;
}

/** GET /drama/following: a followed series with the viewer's progress (board DramaFollowing) */
export interface FollowedSeriesView extends SeriesView {
  /** The last episode the viewer played to the end; null when not started (or not among the newest 50 watched) */
  watched: number | null;
  lastEpisodeAt: string | null;
  /** The next scheduled episode's publish time */
  nextAt: string | null;
}

/** GET /accounts/u/:username/acting: a Character's live series (lead or cast), latest update first */
export interface ActingInView {
  items: Array<{
    series: SeriesCard;
    role: "lead" | "cast";
    completed: boolean;
    /** A new episode came out in the last 7 days of an ongoing series */
    updated: boolean;
  }>;
  /** All live series it appears in */
  total: number;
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

/** GET /drama/episodes/:id/playback: a renewed playlist URL (the player swaps its token in before the old one runs out) */
export interface EpisodePlayback {
  hls: string;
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
  followers: number;
  /** Lead first, then the supporting Characters */
  cast: Array<{ account: AccountSummary; role: "lead" | "supporting" }>;
  /** The account that made the series ("created by @x") */
  owner: { id: string; username: string };
  /** Episode to continue from: the one after the last the viewer played to the end, null if they have not watched */
  resumeEpisode: number | null;
  /** The viewer holds a whole-series unlock */
  seriesUnlocked: boolean;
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
  links?: LinkMap;
}

/** GET /drama/comments/:id/target: where an episode comment lives, for notifications that name only the comment */
export interface EpisodeCommentTarget { seriesId: string; idx: number }

/** Tips on episodes go to the series owner, who must be in the creator program */
export const EpisodeTip = v.object({ points: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100_000)), note: v.optional(v.pipe(v.string(), v.maxLength(140))) });
