import * as v from "valibot";
import type { AccountSummary } from "./common.ts";
import type { LinkMap } from "./links.ts";
import { EpisodeTip } from "./drama.ts";

export const MediaInput = v.object({
  key: v.string(),
  kind: v.picklist(["image", "video"]),
  width: v.number(),
  height: v.number(),
  durationMs: v.optional(v.number()),
});

/** Who can see a post: anyone, approved followers, or only the author (and the accounts that manage it) */
export const POST_VISIBILITIES = ["public", "followers", "private"] as const;
export type PostVisibility = (typeof POST_VISIBILITIES)[number];
/** Who can reply to a post: everyone, accounts its author follows, or accounts its text @mentions (the author always can) */
export const REPLY_POLICIES = ["everyone", "following", "mentioned"] as const;
export type ReplyPolicy = (typeof REPLY_POLICIES)[number];

/** Images per post */
export const POST_MEDIA_MAX = 4;
const PostImages = v.pipe(v.array(MediaInput), v.maxLength(POST_MEDIA_MAX));
/** Place label shown on the post: typed, or the name of a place picked from the place search */
const PostLocation = v.pipe(v.string(), v.trim(), v.maxLength(60));
/** A place from the place search (GET /places): the provider's id and coordinates, sent with its name as `location` */
export const PlaceRef = v.object({
  id: v.pipe(v.string(), v.minLength(1), v.maxLength(40)),
  lat: v.pipe(v.number(), v.minValue(-90), v.maxValue(90)),
  lng: v.pipe(v.number(), v.minValue(-180), v.maxValue(180)),
});
export type PlaceRef = v.InferOutput<typeof PlaceRef>;

/** GET /places?q= */
export const PlaceSearch = v.object({ q: v.pipe(v.string(), v.trim(), v.minLength(2), v.maxLength(80)) });
export interface PlaceView extends PlaceRef {
  name: string;
  /** Where it is: city, region and country, as far as the provider knows */
  detail: string;
}

export const CreatePost = v.object({
  text: v.pipe(v.string(), v.maxLength(2000)),
  media: v.optional(PostImages, []),
  nsfw: v.optional(v.boolean(), false),
  /** Replies take their parent's audience and ignore this */
  visibility: v.optional(v.picklist(POST_VISIBILITIES), "public"),
  /** Replies take their root's policy and ignore this */
  replyPolicy: v.optional(v.picklist(REPLY_POLICIES), "everyone"),
  /** A sound from the music picker (GET /sounds), played with the post */
  sound: v.optional(v.string()),
  location: v.optional(PostLocation),
  /** Only with a location */
  place: v.optional(PlaceRef),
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

/** PUT /posts/:id/visibility: the author changes a published post's audience */
export const SetPostVisibility = v.object({ visibility: v.picklist(POST_VISIBILITIES) });

/** PATCH /drafts/:id: every field of a draft or scheduled post can change; scheduledAt null unschedules */
export const UpdateDraft = v.partial(
  v.object({
    text: v.pipe(v.string(), v.maxLength(2000)),
    media: PostImages,
    nsfw: v.boolean(),
    visibility: v.picklist(POST_VISIBILITIES),
    replyPolicy: v.picklist(REPLY_POLICIES),
    sound: v.nullable(v.string()),
    location: v.nullable(PostLocation),
    place: v.nullable(PlaceRef),
    scheduledAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
  }),
);

/** Tips on posts go to the author, who must be in the creator program */
export const PostTip = EpisodeTip;
/** Most post ids in one POST /posts/views batch */
export const POST_VIEWS_MAX = 50;
/** POST /posts/views: posts the viewer had on screen for a second or more (Shorts: played two seconds), not their own */
export const PostViews = v.object({ ids: v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(40))), v.minLength(1), v.maxLength(POST_VIEWS_MAX)) });

/** Overlay colors offered by the composer */
export const OVERLAY_COLORS = ["#ffffff", "#000000", "#f91880", "#ffd400", "#00ba7c", "#1d9bf0"] as const;

/** Position on the Story frame: x/y are the element's center as fractions of the frame's width and height */
const OverlayPlacement = {
  x: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  y: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  scale: v.optional(v.pipe(v.number(), v.minValue(0.5), v.maxValue(3)), 1),
  rotation: v.optional(v.pipe(v.number(), v.minValue(-180), v.maxValue(180)), 0),
};
const Line = (max: number) => v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(max));

export const StoryOverlayInput = v.variant("type", [
  v.object({ type: v.literal("text"), text: Line(200), color: v.optional(v.picklist(OVERLAY_COLORS), "#ffffff"), background: v.optional(v.boolean(), false), ...OverlayPlacement }),
  v.object({ type: v.literal("emoji"), emoji: Line(16), ...OverlayPlacement }),
  v.object({ type: v.literal("mention"), username: Line(30), ...OverlayPlacement }),
  v.object({
    type: v.literal("link"),
    url: v.pipe(v.string(), v.trim(), v.maxLength(500), v.url(), v.regex(/^https?:\/\//i)),
    label: v.optional(Line(40)),
    ...OverlayPlacement,
  }),
  v.object({ type: v.literal("poll"), question: Line(80), options: v.pipe(v.array(Line(25)), v.minLength(2), v.maxLength(4)), ...OverlayPlacement }),
  /** Q&A sticker: viewers answer the prompt; only the author's managers read the answers */
  v.object({ type: v.literal("question"), prompt: Line(80), ...OverlayPlacement }),
  /** Shares one answer to the author's Q&A sticker; the server fills in the question and the answer */
  v.object({ type: v.literal("answer"), storyId: v.string(), responderId: v.string(), ...OverlayPlacement }),
  /** A post shared to a Story (board Share): the server fills in its author and text; tapping opens the post */
  v.object({ type: v.literal("post"), postId: v.string(), ...OverlayPlacement }),
]);
export type StoryOverlayInput = v.InferOutput<typeof StoryOverlayInput>;

type Placed = Pick<StoryOverlayInput, "x" | "y" | "scale" | "rotation">;

/**
 * As stored and served: mentions carry the account they resolved to; a shared answer carries the question and the
 * answer text, never who answered.
 */
export type StoryOverlay =
  | Exclude<StoryOverlayInput, { type: "mention" | "answer" | "post" }>
  | (Extract<StoryOverlayInput, { type: "mention" }> & { accountId: string })
  | ({ type: "answer"; prompt: string; text: string } & Placed)
  | ({ type: "post"; postId: string; username: string; displayName: string; text: string } & Placed);

/**
 * A new upload (media), one of the poster's earlier uploads (library key), or a public post with a picture (post id:
 * its first picture with a card of the post on top), exactly one of them
 */
export const CreateStory = v.pipe(
  v.object({
    media: v.optional(MediaInput),
    library: v.optional(v.string()),
    post: v.optional(v.string()),
    overlays: v.optional(
      v.pipe(
        v.array(StoryOverlayInput),
        v.maxLength(10),
        v.check((o) => o.filter((x) => x.type === "poll").length <= 1, "one poll per story"),
        v.check((o) => o.filter((x) => x.type === "question").length <= 1, "one question per story"),
        v.check((o) => o.filter((x) => x.type === "answer").length <= 1, "one shared answer per story"),
        v.check((o) => !o.some((x) => x.type === "post"), "the post card comes from `post`"),
      ),
      [],
    ),
    nsfw: v.optional(v.boolean(), false),
    /** A sound (see CreateSound) and where its clip starts; the clip plays for the Story's own length */
    sound: v.optional(v.object({ id: v.string(), startMs: v.pipe(v.number(), v.integer(), v.minValue(0)) })),
    asAccountId: v.optional(v.string()),
  }),
  v.check((s) => [s.media, s.library, s.post].filter((x) => x !== undefined).length === 1, "media, library or post"),
);

/** POST /sounds: turn an audio upload (media kind "audio") into a sound that Stories can use */
export const CreateSound = v.object({
  key: v.string(),
  title: Line(60),
  /** Measured by the client; the server cannot decode audio. Playback never runs past the Story anyway. */
  durationMs: v.pipe(v.number(), v.integer(), v.minValue(1)),
  asAccountId: v.optional(v.string()),
});

export const StoryReply = v.object({
  text: Line(1000),
  /** Idempotency key of the chat message */
  clientId: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  /** Paid DMs: the most the sender agreed to pay */
  maxPricePoints: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 0),
});

export const PollVote = v.object({ option: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(3)) });

/** Answer to a Story's Q&A sticker: one per viewer, final */
export const StoryAnswer = v.object({ text: Line(300) });

/** Quick reactions offered under a Story */
export const STORY_REACTIONS = ["\u{1F602}", "\u{1F62E}", "\u{1F60D}", "\u{1F622}", "\u{1F44F}", "\u{1F525}", "\u{1F389}", "\u{1F4AF}"] as const;
export const StoryReaction = v.object({ emoji: v.picklist(STORY_REACTIONS) });

/** Tips on Stories go to the author, who must be in the creator program */
export const StoryTip = EpisodeTip;

const HighlightTitle = Line(30);
export const CreateHighlight = v.object({
  title: HighlightTitle,
  storyIds: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(100)),
  coverStoryId: v.optional(v.string()),
  asAccountId: v.optional(v.string()),
});
export const UpdateHighlight = v.object({
  title: v.optional(HighlightTitle),
  coverStoryId: v.optional(v.string()),
  add: v.optional(v.pipe(v.array(v.string()), v.maxLength(100)), []),
  remove: v.optional(v.pipe(v.array(v.string()), v.maxLength(100)), []),
});
/** The account's Highlights in their new order; ids left out keep their place after the listed ones */
export const ReorderHighlights = v.object({ ids: v.pipe(v.array(v.string()), v.maxLength(100)), asAccountId: v.optional(v.string()) });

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
  visibility: PostVisibility;
  /** A reply carries its root's policy */
  replyPolicy: ReplyPolicy;
  /** null without a sound, or when staff took it down */
  sound: SoundView | null;
  location: string | null;
  place: PlaceRef | null;
  /** Set when this list entry is a repost: the post shown is the original, reposted by this account */
  repostedBy: AccountSummary | null;
  /** The post this one quotes; unavailable when it is gone or the viewer may not see it */
  quote: QuotedPostView | null;
  /** Post page replies (`?thread=1`): the first replies to this reply; counts.replies says whether there are more */
  thread?: PostView[];
  /** Set on a Short (media holds its one video) */
  short?: ShortInfo;
  /** Short URLs of the links in `text`; absent when there are none */
  links?: LinkMap;
  /** Accepted and shown to its author, not yet written to the database: like, repost, reply and the menu would 404 */
  pending?: true;
}

/** POST /posts: `post` is set when the write is queued (the author sees the post before D1 has it) */
export interface CreatedPost {
  id: string;
  post?: PostView;
}

/** An asynchronously published post as the author's UserHub keeps it (GET /me/pending-posts) */
export interface PendingPostEntry {
  id: string;
  authorId: string;
  replyTo: string | null;
  rootId: string | null;
  view: PostView;
  createdAt: number;
  /** When the write job finished (written or failed); null while it is queued */
  doneAt: number | null;
  /** Error code of a post that could not be written */
  error: string | null;
}

/** A post_failed notification's subject is "<postId>:<error code>"; its text takes the code */
export function postFailedNotice(subjectId: string): { code: string } {
  return { code: subjectId.split(":")[1] || "internal" };
}

export type QuotedPostView =
  | { id: string; unavailable: false; author: AccountSummary; text: string; media: MediaView[]; nsfw: boolean; createdAt: string }
  | { id: string; unavailable: true };

/** GET /posts/:id */
export interface PostDetailView extends PostView {
  /** The author is in the creator program and the viewer does not manage it, so the viewer can tip */
  tippable: boolean;
  /** The viewer may reply under the thread's reply policy (false when signed out) */
  canReply: boolean;
  /** Replies only: the posts above this one, the thread's first post first; one the viewer may not see keeps its place */
  parents?: ThreadParent[];
}

export type ThreadParent = PostView | { id: string; unavailable: true };

/** A draft or scheduled post of the viewer's own account, as the composer resumes it */
export interface DraftView {
  id: string;
  author: AccountSummary;
  text: string;
  /** Media as sent back on save: the upload key plus where to show it */
  media: Array<MediaView & { key: string }>;
  nsfw: boolean;
  visibility: PostVisibility;
  replyPolicy: ReplyPolicy;
  sound: SoundView | null;
  location: string | null;
  place: PlaceRef | null;
  /** The post a draft quote quotes */
  quoteOf: string | null;
  status: "draft" | "scheduled";
  /** Planned publish time; null for an unscheduled draft */
  publishAt: string | null;
  updatedAt: string;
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
  /** The three newest viewers (avatar stack on one's own Story); only for accounts the viewer manages */
  recentViewers?: AccountSummary[];
  overlays: StoryOverlay[];
  /** Present when the Story has a poll. counts: per option, for managers and for viewers who voted; voted: the viewer's option */
  poll: { counts: number[] | null; voted: number | null } | null;
  liked: boolean;
  /** Only for accounts the viewer manages */
  likes: number | null;
  /** The viewer answered the Q&A sticker */
  answered: boolean;
  /** Answers to the Q&A sticker; only for accounts the viewer manages */
  answers: number | null;
  /** The viewer's quick reaction */
  reaction: string | null;
  /** null without a sound, or when staff took the sound down */
  sound: StorySoundView | null;
}

/** A Story's sound: play url from startMs for as long as the Story shows */
export interface StorySoundView {
  id: string;
  title: string;
  /** null for an official sound */
  owner: AccountSummary | null;
  official: boolean;
  artist: string | null;
  url: string;
  startMs: number;
}

/** GET /sounds/:id; also the cards of the music picker (GET /sounds) */
export interface SoundView {
  id: string;
  title: string;
  /** The uploader; null for an official sound, which is the platform's */
  owner: AccountSummary | null;
  official: boolean;
  /** Artist or credit line of an official sound */
  artist: string | null;
  cover: string | null;
  url: string;
  durationMs: number;
  /** Stories made with it */
  uses: number;
  createdAt: string;
}

export const SOUND_LISTS = ["official", "mine", "search"] as const;

/**
 * GET /sounds: the music picker. official: the platform's sounds; mine: the viewer's own uploads (or those of the
 * Character `as` it manages); search: titles holding q. Newest first, cursor pages.
 */
export const SoundListQuery = v.object({
  list: v.picklist(SOUND_LISTS),
  q: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(60))),
  as: v.optional(v.string()),
  cursor: v.optional(v.string()),
});

/** GET /sounds/:id/stories: live Stories using the sound that the viewer may see, newest first */
export interface SoundStoryView {
  id: string;
  author: AccountSummary;
  /** Image, or the video's poster frame */
  thumb: string | null;
  createdAt: string;
}

/** One account's live Stories, oldest first */
export interface StoryReelView {
  account: AccountSummary;
  items: StoryView[];
  canManage: boolean;
  /** The author is in the creator program, so the viewer can tip */
  tippable: boolean;
}

/** GET /stories/:id/viewers (managers of the author only), most recent first */
export interface StoryViewerView {
  account: AccountSummary;
  viewedAt: string;
  liked: boolean;
  replied: boolean;
  reaction: string | null;
}

/** GET /stories/:id/answers (managers of the author only), most recent first */
export interface StoryAnswerView {
  account: AccountSummary;
  text: string;
  answeredAt: string;
}

export interface HighlightView {
  id: string;
  title: string;
  cover: MediaView | null;
  count: number;
}

/** A Highlight's Stories, oldest first; they may be past their expiry */
export interface HighlightReelView extends StoryReelView {
  highlight: HighlightView;
}

/** The viewer's earlier uploads that a Story can reuse, newest first */
export interface LibraryItemView {
  key: string;
  kind: "image" | "video";
  /** Image, or the video's poster frame */
  thumb: string | null;
  width: number;
  height: number;
  durationMs: number | null;
  createdAt: string;
}

/** Stories posted in the last 24 hours against the tier's daily cap */
export interface StoryQuotaView {
  limit: number;
  used: number;
  ttlHours: number;
}

// ---------- Shorts ----------

/** What plays with a Short: the video's own track, a sound instead (the video muted), or nothing */
export const SHORT_AUDIO = ["original", "sound", "mute"] as const;
export type ShortAudio = (typeof SHORT_AUDIO)[number];
export const SHORT_CAPTION_MAX = 150;

/**
 * POST /shorts: publish a Short as a Character the viewer runs (only Characters have Shorts). `videoKey` is the
 * viewer's own video: one from the AI video tool (usable before it is transcoded) or an upload transcoded through
 * /me/uploads/complete. `coverKey`: one of the viewer's scanned pictures; without it the picture a generated video
 * started from, else the transcoded poster.
 */
export const CreateShort = v.object({
  /** A Character the viewer runs; omitted, the viewer posts */
  asAccountId: v.optional(v.string()),
  videoKey: v.string(),
  coverKey: v.optional(v.string()),
  text: v.pipe(v.string(), v.maxLength(SHORT_CAPTION_MAX)),
  nsfw: v.optional(v.boolean(), false),
  visibility: v.optional(v.picklist(POST_VISIBILITIES), "public"),
  audio: v.picklist(SHORT_AUDIO),
  /** Required with audio "sound" */
  sound: v.optional(v.object({ id: v.string(), startMs: v.pipe(v.number(), v.integer(), v.minValue(0)) })),
  scheduledAt: v.optional(v.pipe(v.string(), v.isoTimestamp())),
});

export interface ShortInfo {
  audio: ShortAudio;
  /** With audio "sound"; null once staff took the sound down (then nothing plays) */
  sound: StorySoundView | null;
  cover: string | null;
  /** The viewer follows the author */
  following: boolean;
}

/** An item of GET /shorts and of the profile Shorts tab */
export interface ShortView extends PostView {
  short: ShortInfo;
  /** The author is in the creator program and the viewer does not run it */
  tippable: boolean;
}

export const SHORT_FEEDS = ["for-you", "following"] as const;
/** GET /shorts?feed=: "for-you" ranked per viewer (trending when signed out), "following" the followed Characters' newest */
export const ShortsQuery = v.object({ feed: v.optional(v.picklist(SHORT_FEEDS), "for-you"), cursor: v.optional(v.string()) });
