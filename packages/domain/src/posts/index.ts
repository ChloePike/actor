import type { CreatedPost, DraftView, MediaView, Page, PlaceRef, PostDetailView, PostView, PostVisibility, QueueItem, QuotedPostView, QueueTab, ReplyPolicy, ShortAudio, ShortInfo, SoundView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, idFloor, newId } from "@app/core";
import { batch, ftsQuery, many, one, placeholders, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import { entitlementsOf } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as commerce from "../commerce/index.ts";
import * as creator from "../creator/index.ts";
import * as graph from "../graph/index.ts";
import * as links from "../links/index.ts";
import * as media from "../media/index.ts";
import * as moderation from "../moderation/index.ts";
import * as stories from "../stories/index.ts";
import { extractMentions, notifyMentions } from "./mentions.ts";

export interface PostRow {
  id: string;
  author_id: string;
  kind: "post" | "reply" | "repost" | "quote";
  text: string;
  media: string;
  nsfw: number;
  reply_to: string | null;
  quote_of: string | null;
  repost_of: string | null;
  root_id: string | null;
  visibility: PostVisibility;
  reply_policy: ReplyPolicy;
  location: string | null;
  place_id: string | null;
  lat: number | null;
  lng: number | null;
  likes: number;
  replies: number;
  reposts: number;
  views: number;
  boost_until: number | null;
  created_at: number;
  edited_at: number | null;
  short: number;
  audio: ShortAudio | null;
  sound_id: string | null;
  sound_start: number | null;
}

const COLS = "id, author_id, kind, text, media, nsfw, reply_to, quote_of, repost_of, root_id, visibility, reply_policy, location, place_id, lat, lng, likes, replies, reposts, views, boost_until, created_at, edited_at, short, audio, sound_id, sound_start";

interface StoredMedia {
  key: string;
  kind: "image" | "video";
  width: number;
  height: number;
  hls?: string;
  poster?: string;
  /** A Short's video: its length and cover picture */
  durationMs?: number;
  cover?: string;
}

/** A picture a Character generated: stored under its own upload prefix and scanned before it is attached */
export interface GeneratedMedia {
  key: string;
  kind: "image";
  width: number;
  height: number;
}

export interface CreatePostInput {
  authorId: string;
  text: string;
  media: StoredMedia[];
  nsfw: boolean;
  replyTo?: string;
  quoteOf?: string;
  visibility?: PostVisibility;
  replyPolicy?: ReplyPolicy;
  /** A sound the author may see (GET /sounds) */
  sound?: string;
  location?: string;
  /** A place picked from the place search; kept only with a location */
  place?: PlaceRef;
  scheduledAt?: number;
  /** Keep it in the content queue's drafts; scheduledAt is then only the plan */
  draft?: boolean;
  /** A Short (posts/shorts.ts checks the rest): media is its one video */
  short?: { audio: ShortAudio; sound?: { id: string; startMs: number }; cover?: { key: string; claim: boolean } };
}

/**
 * A post's checks done and its columns decided, ready for `write`. Plain JSON, so it travels in the `posts.write` job.
 * `claim` lists what the media registry must hand to the post.
 */
export type PreparedPost = {
  id: string;
  actorId: string;
  authorId: string;
  kind: "post" | "reply" | "quote";
  text: string;
  media: StoredMedia[];
  claim: Array<{ key: string; kind: "image" | "video" }>;
  untranscoded: boolean;
  nsfw: boolean;
  replyTo: string | null;
  rootId: string | null;
  quoteOf: string | null;
  status: "draft" | "scheduled" | "published";
  publishAt: number | null;
  visibility: PostVisibility;
  replyPolicy: ReplyPolicy;
  location: string | null;
  place: [string | null, number | null, number | null];
  authorPrivate: number;
  short: number;
  audio: ShortAudio | null;
  soundId: string | null;
  soundStart: number | null;
  createdAt: number;
};

/**
 * Every check and read behind a new post, and nothing written: the actor's rights, the parent's audience and reply
 * gate, the sound, the quote, the media (assertClaimable) and the author's privacy. A reply takes its parent's
 * audience; a quote needs a public post.
 */
export async function prepare(ctx: Ctx, actorId: string, input: CreatePostInput): Promise<PreparedPost> {
  if (!input.text.trim() && !input.media.length) throw new AppError("bad_request", "empty post");
  assertMedia(actorId, input.media, !!input.short);
  if (!(await accounts.canManage(ctx, actorId, input.authorId))) throw new AppError("forbidden");
  const id = newId(ctx.now);
  let rootId: string | null = null;
  let visibility = input.visibility ?? "public";
  let replyPolicy = input.replyPolicy ?? "everyone";
  if (input.replyTo) {
    const parent = await visiblePost(ctx, input.replyTo, input.authorId);
    rootId = parent.root_id ?? parent.id;
    visibility = parent.visibility;
    const root = await replyGate(ctx, rootId, input.authorId);
    if (!root.allowed) throw new AppError("reply_restricted");
    replyPolicy = root.policy;
  }
  if (input.sound && !input.short) await stories.sound(ctx, input.sound);
  if (input.quoteOf && (await visiblePost(ctx, input.quoteOf, input.authorId)).visibility !== "public") throw new AppError("forbidden");
  const planned = input.scheduledAt && input.scheduledAt > ctx.now ? input.scheduledAt : null;
  const short = input.short;
  const claim = short?.cover?.claim ? [...input.media, { key: short.cover.key, kind: "image" as const }] : input.media;
  const opts = { untranscoded: !!short };
  await media.assertClaimable(ctx, actorId, claim, opts);
  const stored = await storedMedia(ctx, input.media, !!short);
  if (short?.cover) stored[0]!.cover = short.cover.key;
  const shortSound = short?.audio === "sound" ? short.sound : undefined;
  return {
    id,
    actorId,
    authorId: input.authorId,
    kind: input.replyTo ? "reply" : input.quoteOf ? "quote" : "post",
    text: input.text,
    media: stored,
    claim: claim.map((m) => ({ key: m.key, kind: m.kind })),
    untranscoded: opts.untranscoded,
    nsfw: input.nsfw,
    replyTo: input.replyTo ?? null,
    rootId,
    quoteOf: input.quoteOf ?? null,
    status: input.draft ? "draft" : planned ? "scheduled" : "published",
    publishAt: planned,
    visibility,
    replyPolicy,
    location: input.location?.trim() || null,
    place: placeCols(input.location, input.place),
    authorPrivate: await authorPrivate(ctx, input.authorId),
    short: short ? 1 : 0,
    audio: short?.audio ?? null,
    // A Short's sound (audio = 'sound'), else the post's music
    soundId: shortSound ? shortSound.id : short ? null : (input.sound ?? null),
    soundStart: shortSound ? shortSound.startMs : null,
    createdAt: ctx.now,
  };
}

/**
 * Store a prepared post: claim its media in the registry (so an upload serves one post and its scan can take that post
 * down), insert the row (with a Short's sound use, `soundUse`) and, when published, run the side effects.
 * `redelivered`: the posts.write job may run again, so a row that exists already means a finished write and nothing
 * is done. The one window left: a crash after the insert and before afterPublish dispatches its jobs loses those side
 * effects, since the redelivery sees the row.
 */
export async function write(ctx: Ctx, p: PreparedPost, opts: { soundUse?: D1PreparedStatement | null; redelivered?: boolean } = {}): Promise<void> {
  const db = ctx.db.get("content");
  if (opts.redelivered && (await one(db, "SELECT 1 AS ok FROM posts WHERE id = ?", p.id))) return;
  await media.claimForPost(ctx, p.actorId, p.id, p.claim, { untranscoded: p.untranscoded });
  try {
    const insert = stmt(
      db,
      `INSERT INTO posts (id, author_id, posted_by, kind, text, media, nsfw, reply_to, root_id, quote_of, status, publish_at, visibility, reply_policy, location, place_id, lat, lng, author_private, short, audio, sound_id, sound_start, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id,
      p.authorId,
      p.actorId === p.authorId ? null : p.actorId,
      p.kind,
      p.text,
      JSON.stringify(p.media),
      p.nsfw ? 1 : 0,
      p.replyTo,
      p.rootId,
      p.quoteOf,
      p.status,
      p.publishAt,
      p.visibility,
      p.replyPolicy,
      p.location,
      ...p.place,
      p.authorPrivate,
      p.short,
      p.audio,
      p.soundId,
      p.soundStart,
      p.createdAt,
      p.createdAt,
    );
    await batch(db, opts.soundUse ? [insert, opts.soundUse] : [insert]);
  } catch (e) {
    // A concurrent delivery may have stored the post: its claim stays.
    if (!(opts.redelivered && (await one(db, "SELECT 1 AS ok FROM posts WHERE id = ?", p.id)))) await media.releasePost(ctx, p.id);
    throw e;
  }
  if (p.status === "published") await afterPublish(ctx, p.id, p.authorId, p.replyTo);
}

/**
 * Media is claimed for the post in the media registry (media.claimForPost), so an upload serves one post and its
 * scan can take that post down. A reply takes its parent's audience; a quote needs a public post.
 */
export async function create(ctx: Ctx, actorId: string, input: CreatePostInput): Promise<string> {
  const prepared = await prepare(ctx, actorId, input);
  const short = input.short;
  // The sound is checked before anything is claimed; its use is counted with the insert.
  const soundUse = short?.audio === "sound" && short.sound ? await stories.useSound(ctx, actorId, short.sound.id, short.sound.startMs) : null;
  await write(ctx, prepared, { soundUse });
  return prepared.id;
}

/**
 * Publish now without waiting for the D1 primary: the checks run here, the author's UserHub gets the post to show at
 * once (`pending`), and the `posts.write` job stores it and runs the side effects. Drafts, scheduled posts and Shorts
 * (their sound use is counted with the insert), and runs without the hub (tests, local runs of other apps), take the
 * synchronous `create`.
 */
export async function publishAsync(ctx: Ctx, actorId: string, input: CreatePostInput): Promise<CreatedPost> {
  const hub = ctx.realtime.pendingPosts;
  const now = !input.draft && !input.short && !(input.scheduledAt && input.scheduledAt > ctx.now);
  if (!hub || !now) return { id: await create(ctx, actorId, input) };
  const prepared = await prepare(ctx, actorId, input);
  const view = await pendingView(ctx, prepared);
  await hub.put(actorId, { id: prepared.id, authorId: prepared.authorId, replyTo: prepared.replyTo, rootId: prepared.rootId, view, createdAt: prepared.createdAt });
  try {
    await ctx.jobs.dispatch({ type: "posts.write", actorId, post: prepared });
  } catch (e) {
    await hub.settle(actorId, prepared.id, "internal").catch(() => {});
    throw e;
  }
  return { id: prepared.id, post: view };
}

/** The post as hydrate would show it right after publishing, built from the prepared columns instead of D1 */
async function pendingView(ctx: Ctx, p: PreparedPost): Promise<PostView> {
  const [authors, sounds, quoted, linksOf] = await Promise.all([
    accounts.summaries(ctx, [p.authorId]),
    p.soundId ? stories.soundCards(ctx, [p.soundId]) : Promise.resolve(new Map<string, SoundView>()),
    p.quoteOf ? hydrate(ctx, [p.quoteOf], { direct: true }) : Promise.resolve([]),
    links.lookup(ctx, [{ text: p.text, by: p.authorId }]),
  ]);
  const author = authors.get(p.authorId);
  if (!author) throw new AppError("not_found");
  const mediaOf = mediaViews(ctx, JSON.stringify(p.media));
  const q = quoted[0];
  return {
    id: p.id,
    author,
    text: p.text,
    media: mediaOf,
    nsfw: p.nsfw,
    createdAt: new Date(p.createdAt).toISOString(),
    counts: { likes: 0, replies: 0, reposts: 0, views: 0 },
    viewer: { liked: false, reposted: false, bookmarked: false },
    replyTo: p.replyTo,
    boosted: false,
    editedAt: null,
    visibility: p.visibility,
    replyPolicy: p.replyPolicy,
    sound: (p.soundId && sounds.get(p.soundId)) || null,
    location: p.location,
    place: placeOf({ place_id: p.place[0], lat: p.place[1], lng: p.place[2] }),
    repostedBy: null,
    quote: p.quoteOf ? (q ? { id: q.id, unavailable: false, author: q.author, text: q.text, media: q.media, nsfw: q.nsfw, createdAt: q.createdAt } : { id: p.quoteOf, unavailable: true }) : null,
    ...links.withLinks(linksOf(p.text)),
    pending: true,
  };
}

/** place_id, lat, lng: a picked place only goes with a location label */
function placeCols(location: string | null | undefined, place: PlaceRef | null | undefined): [string | null, number | null, number | null] {
  return location?.trim() && place ? [place.id, place.lat, place.lng] : [null, null, null];
}

function placeOf(r: { place_id: string | null; lat: number | null; lng: number | null }): PlaceRef | null {
  return r.place_id && r.lat !== null && r.lng !== null ? { id: r.place_id, lat: r.lat, lng: r.lng } : null;
}

/**
 * Posts carry images (spec: image-and-text posts), or one video made with the AI tool (domain/creation stores those
 * as `u/<id>/gen-*`) and nothing else; each one the actor's own upload.
 */
function assertMedia(actorId: string, items: StoredMedia[], short: boolean): void {
  const videos = items.filter((m) => m.kind === "video");
  // A Short is one video: generated, or an upload transcoded first (claimForPost checks which)
  if (short ? items.length !== 1 || !videos.length : videos.length && (items.length > 1 || !videos[0]!.key.startsWith(`u/${actorId}/gen-`))) {
    throw new AppError("bad_request", short ? "one video" : "images or one generated video");
  }
  // Upload keys are namespaced by uploader (see media.requestUpload).
  if (items.some((m) => !m.key.startsWith(`u/${actorId}/`))) throw new AppError("forbidden");
}

/**
 * What the post row keeps: an image as given, a video with its HLS playlist and poster (claimed, so transcoded). A
 * Short's generated video may still be transcoding: the transcode job adds the playlist and poster to the row later.
 */
async function storedMedia(ctx: Ctx, items: StoredMedia[], short = false): Promise<StoredMedia[]> {
  return Promise.all(
    items.map(async (m): Promise<StoredMedia> => {
      if (m.kind === "image") return { key: m.key, kind: "image", width: m.width, height: m.height };
      const v = await media.videoMeta(ctx, m.key);
      if (!v || (!v.hls && !short)) throw new AppError("bad_request", "video not transcoded");
      return {
        key: m.key,
        kind: "video",
        width: v.width || m.width,
        height: v.height || m.height,
        ...(v.hls ? { hls: v.hls, poster: v.poster! } : {}),
        ...(short && v.durationMs ? { durationMs: v.durationMs } : {}),
      };
    }),
  );
}

/**
 * The author's privacy, copied onto the post. A replica may be a moment stale; the posts.privacy job rewrites the
 * column on every toggle and hydrate still filters by graph.visibility, so a stale value never exposes a post.
 */
async function authorPrivate(ctx: Ctx, authorId: string): Promise<number> {
  const a = await one<{ is_private: number }>(ctx.db.get("core"), "SELECT MAX(is_private, only_me) AS is_private FROM accounts WHERE id = ?", authorId);
  return a?.is_private ? 1 : 0;
}

/**
 * A post a Character wrote by itself (no acting human, so posted_by stays empty). It is never visible before the AI
 * check: with review off it is a draft waiting for the moderation.scan verdict (applyScan publishes it); with review
 * on it waits in the content queue as a draft planned for now, and approval hands it to the same check.
 */
export async function createGenerated(
  ctx: Ctx,
  authorId: string,
  input: { text: string; nsfw: boolean; review: boolean; replyTo?: string; quoteOf?: string; media?: GeneratedMedia[] },
): Promise<string> {
  const id = newId(ctx.now);
  // A comment or a quote: the same gate, of a post the Character can see.
  const rootId = input.replyTo ? await visiblePost(ctx, input.replyTo, authorId).then((parent) => parent.root_id ?? parent.id) : null;
  const gate = rootId ? await replyGate(ctx, rootId, authorId) : null;
  if (gate && !gate.allowed) throw new AppError("reply_restricted");
  const replyPolicy = gate?.policy ?? "everyone";
  if (input.quoteOf) await visiblePost(ctx, input.quoteOf, authorId);
  await run(
    ctx.db.get("content"),
    "INSERT INTO posts (id, author_id, kind, text, media, nsfw, reply_to, root_id, quote_of, reply_policy, status, review, ai_status, publish_at, author_private, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)",
    id,
    authorId,
    input.replyTo ? "reply" : input.quoteOf ? "quote" : "post",
    input.text,
    JSON.stringify(input.media ?? []),
    input.nsfw ? 1 : 0,
    input.replyTo ?? null,
    rootId,
    input.quoteOf ?? null,
    replyPolicy,
    input.review ? 1 : 0,
    input.review ? null : "pending",
    input.review ? ctx.now : null,
    await authorPrivate(ctx, authorId),
    ctx.now,
    ctx.now,
  );
  if (!input.review) await ctx.jobs.dispatch({ type: "moderation.scan", subject: "post", id });
  return id;
}

/**
 * Apply a moderation.scan verdict (the labels that crossed their thresholds; empty = pass) to a post.
 * - A gated draft (ai_status 'pending') is published on pass, or scheduled when planned for later; when blocked it
 *   stays a draft flagged with the labels and the Character's owner is notified.
 * - A published post that is blocked is taken down and filed as a report, so staff can restore false positives. The
 *   author (a Character's owner) gets the takedown notice and can appeal.
 * Every write is conditional on the state that was read, so a redelivered job changes nothing.
 */
export async function applyScan(ctx: Ctx, postId: string, labels: string[]): Promise<"published" | "scheduled" | "flagged" | "removed" | null> {
  const db = ctx.db.get("content");
  const p = await one<{ author_id: string; status: string; ai_status: string | null; publish_at: number | null; reply_to: string | null; kind: string; posted_by: string | null; review: number }>(
    db,
    "SELECT author_id, status, ai_status, publish_at, reply_to, kind, posted_by, review FROM posts WHERE id = ?",
    postId,
  );
  if (!p) return null;
  if (p.ai_status === "pending" && p.status === "draft") {
    if (labels.length) {
      const r = await run(db, "UPDATE posts SET ai_status = 'flagged', ai_labels = ?, updated_at = ? WHERE id = ? AND ai_status = 'pending'", JSON.stringify(labels), ctx.now, postId);
      if (!r.meta.changes) return null;
      const owner = (await accounts.byId(ctx, p.author_id))?.owner_id ?? p.author_id;
      await moderation.logBlock(ctx, "post", postId, owner, labels, { strike: false });
      await ctx.jobs.dispatch({ type: "notify", accountId: owner, kind: "post_flagged", actorId: p.author_id, subjectId: postId });
      return "flagged";
    }
    if (p.publish_at !== null && p.publish_at > ctx.now) {
      const r = await run(db, "UPDATE posts SET status = 'scheduled', ai_status = NULL, updated_at = ? WHERE id = ? AND status = 'draft' AND ai_status = 'pending'", ctx.now, postId);
      return r.meta.changes ? "scheduled" : null;
    }
    const r = await run(db, "UPDATE posts SET status = 'published', ai_status = NULL, created_at = ?, updated_at = ? WHERE id = ? AND status = 'draft' AND ai_status = 'pending'", ctx.now, ctx.now, postId);
    if (!r.meta.changes) return null;
    await afterPublish(ctx, postId, p.author_id, p.reply_to, { scanned: true });
    // A Character's auto-post that went out without the queue: its owner hears about it (board Notifications)
    if (p.kind === "post" && !p.posted_by && !p.review) {
      const owner = (await accounts.byId(ctx, p.author_id))?.owner_id;
      if (owner) await ctx.jobs.dispatch({ type: "notify", accountId: owner, kind: "character_posted", actorId: p.author_id, subjectId: postId });
    }
    return "published";
  }
  if (p.status !== "published") return null;
  if (!labels.length) return null;
  // The jobs Worker cannot reach CounterShard, so a reply's parent count is corrected in D1 directly (only if the
  // takedown changed a row); the shard only adds deltas on top.
  await batch(db, [
    stmt(db, "UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ? AND status = 'published'", ctx.now, postId),
    ...(p.reply_to ? [stmt(db, "UPDATE posts SET replies = MAX(replies - 1, 0) WHERE id = ? AND changes() = 1", p.reply_to)] : []),
    stmt(db, "INSERT INTO reports (id, reporter_id, subject, subject_id, reason, created_at) VALUES (?, ?, 'post', ?, ?, ?)", newId(ctx.now), moderation.SYSTEM_REPORTER, postId, `ai: ${labels.join(", ")}`.slice(0, 500), ctx.now),
  ]);
  // The takedown record tells the author (a Character's owner) why, and lets them appeal.
  await moderation.logBlock(ctx, "post", postId, p.author_id, labels);
  await ctx.jobs.dispatch({ type: "public.refresh", subject: "post", id: postId });
  await ctx.jobs.dispatch({ type: "recommend.index", subject: "post", id: postId });
  return "removed";
}

/**
 * Post-publish side effects, all asynchronous: fan-out, search, moderation, notifications, counters, and Characters
 * answering replies and mentions.
 * `scanned`: the text has just passed the AI check, so it is not scanned again.
 */
export async function afterPublish(ctx: Ctx, postId: string, authorId: string, replyTo: string | null, opts: { scanned?: boolean } = {}): Promise<void> {
  await run(ctx.db.get("core"), "UPDATE accounts SET posts = posts + 1 WHERE id = ?", authorId);
  const jobs: Parameters<Ctx["jobs"]["dispatchMany"]>[0] = [{ type: "search.index", postId }];
  // A person's post gets the rule-based spam check, and the AI check only when sampled; generated ones were gated already.
  if (!opts.scanned) jobs.push({ type: "moderation.scan", subject: "post", id: postId, ai: await moderation.sampled(ctx, authorId) });
  await notifyMentions(ctx, postId, authorId);
  if (replyTo) {
    await ctx.realtime.bumpCounter(replyTo, "replies", 1);
    const parent = await one<{ author_id: string }>(ctx.db.get("content"), "SELECT author_id FROM posts WHERE id = ?", replyTo);
    if (parent && parent.author_id !== authorId) {
      jobs.push({ type: "notify", accountId: parent.author_id, kind: "reply", actorId: authorId, subjectId: postId });
      jobs.push({ type: "recommend.signal", accountId: authorId, signal: "reply", subject: "post", id: replyTo });
    }
    // Characters answer replies to them (character.engage decides whether the parent's author is one).
    jobs.push({ type: "character.engage", postId });
  } else {
    jobs.push({ type: "fanout.post", postId, authorId }, { type: "notify.subscribers", postId, authorId });
    const p = await one<{ text: string; quote_of: string | null }>(ctx.db.get("content"), "SELECT text, quote_of FROM posts WHERE id = ?", postId);
    if (p?.text.includes("@")) jobs.push({ type: "character.engage", postId });
    if (p?.quote_of) jobs.push({ type: "recommend.signal", accountId: authorId, signal: "repost", subject: "post", id: p.quote_of });
    // Embedded at once: most posts are never checked. A takedown or block drops the vector again.
    jobs.push({ type: "recommend.index", subject: "post", id: postId });
  }
  await ctx.jobs.dispatchMany(jobs);
}

export async function remove(ctx: Ctx, actorId: string, postId: string): Promise<void> {
  const db = ctx.db.get("content");
  const p = await one<{ author_id: string; status: string; reply_to: string | null }>(db, "SELECT author_id, status, reply_to FROM posts WHERE id = ?", postId);
  if (!p) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  // Conditional on the status read, so only the delete that unpublishes a reply lowers its parent's count.
  const r = await run(db, "UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ? AND status = ?", ctx.now, postId, p.status);
  if (r.meta.changes && p.status === "published") {
    if (p.reply_to) await ctx.realtime.bumpCounter(p.reply_to, "replies", -1);
    await run(ctx.db.get("core"), "UPDATE accounts SET posts = MAX(posts - 1, 0), pinned_post_id = NULLIF(pinned_post_id, ?) WHERE id = ?", postId, p.author_id);
  }
  // A deleted draft gives its images back for reuse; a published post keeps them in case staff restore it.
  if (r.meta.changes && (p.status === "draft" || p.status === "scheduled")) await media.releasePost(ctx, postId);
  await ctx.jobs.dispatchMany([{ type: "recommend.index", subject: "post", id: postId }, { type: "public.refresh", subject: "post", id: postId }]);
}

/**
 * Text edit of a published or scheduled post, a membership entitlement (tiers[n].editContent) of the acting account.
 * Search, topics (search.index diffs the hashtags) and moderation run again on the new text. Only edits of a
 * published post are marked: a scheduled post has not been seen yet. Accounts the edit newly mentions are notified;
 * a scheduled post notifies everyone it mentions when it is published.
 */
export async function edit(ctx: Ctx, actorId: string, postId: string, text: string): Promise<void> {
  const db = ctx.db.get("content");
  const p = await one<{ author_id: string; kind: PostRow["kind"]; text: string; media: string; status: string }>(db, "SELECT author_id, kind, text, media, status FROM posts WHERE id = ?", postId);
  if (!p || (p.status !== "published" && p.status !== "scheduled") || p.kind === "repost") throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  if (!(await entitlementsOf(ctx, actorId))?.editContent) throw new AppError("tier_required", "editing requires membership");
  if (!text.trim() && p.media === "[]") throw new AppError("bad_request", "empty post");
  await run(
    db,
    "UPDATE posts SET text = ?1, updated_at = ?2, edited_at = CASE WHEN status = 'published' THEN ?2 ELSE edited_at END WHERE id = ?3",
    text, ctx.now, postId,
  );
  if (p.status === "published") {
    await ctx.jobs.dispatchMany([
      { type: "search.index", postId },
      { type: "public.refresh", subject: "post", id: postId },
      { type: "moderation.scan", subject: "post", id: postId, ai: await moderation.sampled(ctx, p.author_id) },
    ]);
    await notifyMentions(ctx, postId, p.author_id, p.text);
  }
}

/**
 * Whether the viewer is in a post's audience. The owner is the post's author, or for a reply the author of the post it
 * answers (a reply copies that post's audience). Managers of the owner always are.
 */
function inAudience(visibility: PostVisibility, ownerId: string, vis: graph.Visibility): boolean {
  if (visibility === "public" || vis.managed.has(ownerId)) return true;
  return visibility === "followers" && vis.followed.has(ownerId);
}

/** Author of the root post, read only for replies with a limited audience (an indexed lookup per such row) */
const ROOT_AUTHOR = "CASE WHEN p.visibility <> 'public' AND p.root_id IS NOT NULL THEN (SELECT r.author_id FROM posts r WHERE r.id = p.root_id) END AS root_author";

interface VisibleRow {
  id: string;
  author_id: string;
  kind: PostRow["kind"];
  root_id: string | null;
  visibility: PostVisibility;
  author_private: number;
  root_author: string | null;
}

/** A published post the given account may see (private authors, blocks, the post's audience); not_found otherwise. */
async function visiblePost(ctx: Ctx, postId: string, viewerId: string | null): Promise<VisibleRow> {
  const p = await one<VisibleRow>(
    ctx.db.get("content"),
    `SELECT p.id, p.author_id, p.kind, p.root_id, p.visibility, p.author_private, ${ROOT_AUTHOR} FROM posts p WHERE p.id = ? AND p.status = 'published'`,
    postId,
  );
  if (!p) throw new AppError("not_found");
  const owner = p.root_author ?? p.author_id;
  const vis = await graph.visibility(ctx, [p.author_id, owner], viewerId);
  if (vis.hidden.has(p.author_id) || vis.hidden.has(owner) || !inAudience(p.visibility, owner, vis)) throw new AppError("not_found");
  return p;
}

/**
 * The thread's reply policy and whether the account may reply under it: the root's author and the people who run it
 * always may; "following" admits accounts the root's author follows, "mentioned" accounts its text @mentions.
 */
async function replyGate(ctx: Ctx, rootId: string, accountId: string): Promise<{ policy: ReplyPolicy; allowed: boolean }> {
  const root = await one<{ author_id: string; reply_policy: ReplyPolicy; text: string }>(ctx.db.get("content"), "SELECT author_id, reply_policy, text FROM posts WHERE id = ?", rootId);
  if (!root) throw new AppError("not_found");
  const policy = root.reply_policy;
  if (policy === "everyone" || (await accounts.canManage(ctx, accountId, root.author_id))) return { policy, allowed: true };
  if (policy === "following") {
    const f = await one(ctx.db.get("core"), "SELECT 1 AS ok FROM follows WHERE follower_id = ? AND followee_id = ?", root.author_id, accountId);
    return { policy, allowed: !!f };
  }
  const username = (await accounts.byId(ctx, accountId))?.username;
  return { policy, allowed: !!username && extractMentions(root.text).includes(username.toLowerCase()) };
}

/** Whether the account may reply to this post (its thread's root decides); false for unknown posts */
export async function canReply(ctx: Ctx, postId: string, accountId: string): Promise<boolean> {
  const p = await one<{ id: string; root_id: string | null }>(ctx.db.get("content"), "SELECT id, root_id FROM posts WHERE id = ? AND status = 'published'", postId);
  return !!p && (await replyGate(ctx, p.root_id ?? p.id, accountId)).allowed;
}

export async function like(ctx: Ctx, accountId: string, postId: string, on: boolean): Promise<void> {
  const db = ctx.db.get("content");
  const post = on ? await visiblePost(ctx, postId, accountId) : null;
  const [r] = await batch(db, [
    on
      ? stmt(db, "INSERT OR IGNORE INTO likes (account_id, post_id, created_at) VALUES (?, ?, ?)", accountId, postId, ctx.now)
      : stmt(db, "DELETE FROM likes WHERE account_id = ? AND post_id = ?", accountId, postId),
  ]);
  if (!r?.meta.changes) return;
  // Counters are merged in CounterShard and flushed in batches, so a hot post cannot hammer D1
  await ctx.realtime.bumpCounter(postId, "likes", on ? 1 : -1);
  if (post && post.author_id !== accountId) {
    await ctx.jobs.dispatchMany([
      { type: "notify", accountId: post.author_id, kind: post.root_id ? "comment_like" : "like", actorId: accountId, subjectId: postId },
      { type: "recommend.signal", accountId, signal: "like", subject: "post", id: postId },
    ]);
  }
}

/**
 * POST /posts/views: posts the viewer had on screen (a second or more; Shorts played two seconds), batched by the
 * client. Nothing is written here: one posts.viewed job per batch counts them (recordViews).
 */
export async function queueViews(ctx: Ctx, viewerId: string, ids: string[]): Promise<void> {
  await moderation.checkRate(ctx, viewerId, "post_views");
  await ctx.jobs.dispatch({ type: "posts.viewed", accountId: viewerId, ids: [...new Set(ids)] });
}

/** posts.viewed job: each published post of someone else gets a view (CounterShard), and its author the viewer's heat */
export async function recordViews(ctx: Ctx, viewerId: string, ids: string[]): Promise<void> {
  const rows = await many<{ id: string; author_id: string }>(
    ctx.db.get("content"),
    "SELECT id, author_id FROM posts WHERE id IN (SELECT value FROM json_each(?)) AND status = 'published' AND author_id <> ?",
    JSON.stringify(ids),
    viewerId,
  );
  await Promise.all(rows.map((r) => ctx.realtime.bumpCounter(r.id, "views", 1)));
  await creator.recordViewHeat(ctx, viewerId, rows.map((r) => r.author_id));
}

export async function bookmark(ctx: Ctx, accountId: string, postId: string, on: boolean): Promise<void> {
  const db = ctx.db.get("content");
  if (on) {
    const post = await visiblePost(ctx, postId, accountId);
    const r = await run(db, "INSERT OR IGNORE INTO bookmarks (account_id, post_id, created_at) VALUES (?, ?, ?)", accountId, postId, ctx.now);
    if (r.meta.changes && post.author_id !== accountId) await ctx.jobs.dispatch({ type: "recommend.signal", accountId, signal: "bookmark", subject: "post", id: postId });
  } else await run(db, "DELETE FROM bookmarks WHERE account_id = ? AND post_id = ?", accountId, postId);
}

type HydrateRow = PostRow & { root_author: string | null };

const HYDRATE_SELECT = `SELECT ${COLS.split(", ").map((c) => `p.${c}`).join(", ")}, ${ROOT_AUTHOR} FROM posts p`;

/**
 * Turn post IDs into views with at most 9 queries (posts, reposted originals, quoted posts, authors, visibility, my
 * likes, my bookmarks, my reposts, my content filter: NSFW display, muted words, hidden kinds), all replica-safe. Input
 * order is preserved; removed posts and posts the viewer may not see (graph.visibility, the post's audience) are
 * skipped. A repost entry becomes its original with `repostedBy` set; the content filter applies to the original.
 * A quoted post is embedded when the viewer may see it (blocks and its audience; mutes do not hide it, the viewer
 * chose to read the quoting post) and marked unavailable otherwise, when it is gone, or when it is NSFW and the
 * viewer hides NSFW.
 * Lists also drop authors the viewer blocked or muted; `direct` (one post, or the author's own profile) keeps them.
 * Lists exclude most of these in SQL already (author_private, visibility, graph.excludedAuthors) and go through
 * collect(), so this filter is a safety net for followers of private accounts, stale privacy flags and capped
 * exclusion sets.
 */
export async function hydrate(ctx: Ctx, ids: string[], opts: { direct?: boolean } = {}): Promise<PostView[]> {
  if (!ids.length) return [];
  const db = ctx.db.get("content");
  const rows = await many<HydrateRow>(db, `${HYDRATE_SELECT} WHERE p.id IN (${placeholders(ids.length)}) AND p.status = 'published'`, ...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const missing = [...new Set(rows.flatMap((r) => (r.kind === "repost" && r.repost_of && !byId.has(r.repost_of) ? [r.repost_of] : [])))];
  if (missing.length) {
    for (const r of await many<HydrateRow>(db, `${HYDRATE_SELECT} WHERE p.id IN (${placeholders(missing.length)}) AND p.status = 'published'`, ...missing)) byId.set(r.id, r);
  }
  const quoted = [...new Set([...byId.values()].flatMap((r) => (r.quote_of && !byId.has(r.quote_of) ? [r.quote_of] : [])))];
  const quotes = new Map<string, HydrateRow>();
  if (quoted.length) {
    for (const r of await many<HydrateRow>(db, `${HYDRATE_SELECT} WHERE p.id IN (${placeholders(quoted.length)}) AND p.status = 'published'`, ...quoted)) quotes.set(r.id, r);
  }
  const all = [...byId.values()];
  const shown = all.filter((r) => r.kind !== "repost").map((r) => r.id);
  const people = [...new Set([...all, ...quotes.values()].flatMap((r) => (r.root_author ? [r.author_id, r.root_author] : [r.author_id])))];
  const viewer = ctx.viewer?.id;
  const mine = (sql: string) => (viewer && shown.length ? many<{ post_id: string }>(db, sql.replace("$IDS", placeholders(shown.length)), viewer, ...shown) : Promise.resolve([]));
  const soundIds = [...new Set(all.flatMap((r) => (r.sound_id ? [r.sound_id] : [])))];
  const [authors, vis, liked, saved, reposted, filter, sounds] = await Promise.all([
    accounts.summaries(ctx, people),
    graph.visibility(ctx, people),
    mine("SELECT post_id FROM likes WHERE account_id = ? AND post_id IN ($IDS)"),
    mine("SELECT post_id FROM bookmarks WHERE account_id = ? AND post_id IN ($IDS)"),
    mine("SELECT repost_of AS post_id FROM posts INDEXED BY posts_repost_once WHERE author_id = ? AND kind = 'repost' AND status = 'published' AND repost_of IN ($IDS)"),
    accounts.contentFilter(ctx),
    soundIds.length ? stories.soundCards(ctx, soundIds) : Promise.resolve(new Map<string, SoundView>()),
  ]);
  const linksOf = await links.lookup(ctx, all.map((r) => ({ text: r.text, by: r.author_id })));
  const likedSet = new Set(liked.map((r) => r.post_id));
  const savedSet = new Set(saved.map((r) => r.post_id));
  const repostedSet = new Set(reposted.map((r) => r.post_id));
  const visible = (r: HydrateRow, direct = opts.direct) => {
    const owner = r.root_author ?? r.author_id;
    return authors.has(r.author_id) && !vis.hidden.has(r.author_id) && !vis.hidden.has(owner) && (direct || !vis.filtered.has(r.author_id)) && inAudience(r.visibility, owner, vis);
  };
  const quoteView = (id: string): QuotedPostView => {
    const q = byId.get(id) ?? quotes.get(id);
    if (!q || q.kind === "repost" || !visible(q, true) || (!!q.nsfw && filter.nsfw === "hide")) return { id, unavailable: true };
    return { id, unavailable: false, author: authors.get(q.author_id)!, text: q.text, media: mediaViews(ctx, q.media), nsfw: !!q.nsfw, createdAt: new Date(q.created_at).toISOString() };
  };
  const out: PostView[] = [];
  for (const id of ids) {
    const entry = byId.get(id);
    if (!entry || !visible(entry)) continue;
    const r = entry.kind === "repost" ? (entry.repost_of ? byId.get(entry.repost_of) : undefined) : entry;
    if (!r || r.kind === "repost" || !visible(r)) continue;
    const author = authors.get(r.author_id)!;
    const media = mediaViews(ctx, r.media);
    // The viewer's own posts and their Characters' are never filtered; opened directly, only the NSFW age gate applies.
    const own = !!viewer && (r.author_id === viewer || author.creator?.id === viewer);
    if (!own && (opts.direct ? !!r.nsfw && filter.nsfw === "hide" : accounts.filteredPost(filter, { text: r.text, nsfw: !!r.nsfw, byCharacter: author.kind === "character", video: media.some((m) => m.kind === "video") }))) continue;
    out.push({
      id: r.id,
      author: authors.get(r.author_id)!,
      text: r.text,
      media,
      nsfw: !!r.nsfw,
      createdAt: new Date(r.created_at).toISOString(),
      counts: { likes: r.likes, replies: r.replies, reposts: r.reposts, views: r.views },
      viewer: { liked: likedSet.has(r.id), reposted: repostedSet.has(r.id), bookmarked: savedSet.has(r.id) },
      replyTo: r.reply_to,
      boosted: !!r.boost_until && r.boost_until > ctx.now,
      editedAt: r.edited_at ? new Date(r.edited_at).toISOString() : null,
      visibility: r.visibility,
      replyPolicy: r.reply_policy,
      sound: (!r.short && r.sound_id && sounds.get(r.sound_id)) || null,
      location: r.location,
      place: placeOf(r),
      repostedBy: entry === r ? null : authors.get(entry.author_id)!,
      quote: r.quote_of ? quoteView(r.quote_of) : null,
      ...links.withLinks(linksOf(r.text)),
      ...(r.short ? { short: shortInfo(ctx, r, sounds, vis.followed.has(r.author_id)) } : {}),
    });
  }
  return out;
}

function shortInfo(ctx: Ctx, r: PostRow, sounds: Map<string, SoundView>, following: boolean): ShortInfo {
  const video = (JSON.parse(r.media) as StoredMedia[])[0];
  const s = r.sound_id ? sounds.get(r.sound_id) : undefined;
  const cover = video?.cover ?? video?.poster;
  return {
    audio: r.audio ?? "original",
    sound: s ? { id: s.id, title: s.title, owner: s.owner, official: s.official, artist: s.artist, url: s.url, startMs: r.sound_start ?? 0 } : null,
    cover: cover ? ctx.media.publicUrl(cover) : null,
    following,
  };
}

function mediaViews(ctx: Ctx, json: string): MediaView[] {
  return (JSON.parse(json) as StoredMedia[]).map((m) => ({
    url: ctx.media.publicUrl(m.key),
    kind: m.kind,
    width: m.width,
    height: m.height,
    hls: m.hls ? ctx.media.publicUrl(m.hls) : undefined,
    poster: m.poster ? ctx.media.publicUrl(m.poster) : undefined,
  }));
}

/** A candidate row of a list: the post and the cursor that resumes the list right after it */
export interface Candidate {
  id: string;
  key: Array<string | number>;
}

/** Extra reads collect() may make when hydrate drops rows */
const TOP_UPS = 2;

/**
 * Page a post list so it comes back full whenever more rows exist. `read(after, n)` returns up to n candidates after
 * the decoded cursor (null = from the start); they are hydrated, and while the page is short and the source has more,
 * it reads again after the last candidate, at most TOP_UPS times. The cursor is the last candidate read, not the last
 * item returned, so rows dropped as invisible are never read twice. Sources should exclude what they can in SQL, so
 * the extra reads stay rare.
 */
export async function collect(
  ctx: Ctx,
  read: (after: string[] | null, n: number) => Promise<Candidate[]>,
  cursor: string | undefined,
  limit: number,
  opts: { direct?: boolean } = {},
): Promise<Page<PostView>> {
  const items: PostView[] = [];
  let after = decodeCursor(cursor);
  for (let round = 0; round <= TOP_UPS; round++) {
    const need = limit - items.length;
    const rows = await read(after, need + 1);
    const take = rows.slice(0, need);
    items.push(...(await hydrate(ctx, take.map((r) => r.id), opts)));
    if (rows.length <= need) return { items, next: null };
    after = take[take.length - 1]!.key.map(String);
    if (items.length >= limit) break;
  }
  return { items, next: after ? encodeCursor(after) : null };
}

/**
 * SQL filter of a public list on alias p: published, public audience, not by a private author, not by an author in the JSON array from
 * graph.excludedAuthors (bound once, as the next parameter).
 */
export const PUBLIC_POSTS = "p.status = 'published' AND p.visibility = 'public' AND p.author_private = 0 AND p.author_id NOT IN (SELECT value FROM json_each(?))";

/** Profile "Posts" tab, reposts included; private_account / not_found when the viewer may not see the author */
export async function byAuthor(ctx: Ctx, authorId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const rel = await graph.assertCanView(ctx, authorId);
  const audiences = JSON.stringify(rel.manages ? ["public", "followers", "private"] : rel.following ? ["public", "followers"] : ["public"]);
  const db = ctx.db.get("content");
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string }>(
          db,
          `SELECT id FROM posts WHERE author_id = ? AND status = 'published' AND kind <> 'reply' AND visibility IN (SELECT value FROM json_each(?)) ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
          ...(c ? [authorId, audiences, c[0], n] : [authorId, audiences, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.id] })),
    cursor,
    limit,
    { direct: true },
  );
}

/** Replies shown under each reply on the post page; the rest are on that reply's own page */
export const THREAD_REPLIES = 2;

/**
 * Replies under a post the viewer may see. Blocked and muted authors are excluded in SQL; replies by private authors
 * are left to hydrate, because the viewer may follow them. `thread`: each reply also carries its first replies (one
 * read for the whole page, ordered by id per parent).
 */
export async function replies(ctx: Ctx, postId: string, cursor: string | undefined, limit: number, opts: { thread?: boolean } = {}): Promise<Page<PostView>> {
  await visiblePost(ctx, postId, ctx.viewer?.id ?? null);
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx);
  const page = await collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string }>(
          db,
          `SELECT id FROM posts WHERE reply_to = ? AND status = 'published' AND author_id NOT IN (SELECT value FROM json_each(?)) ${c ? "AND id > ?" : ""} ORDER BY id LIMIT ?`,
          ...(c ? [postId, ex, c[0], n] : [postId, ex, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.id] })),
    cursor,
    limit,
  );
  // Every reply on the page is a parent: counts.replies trails new replies until the counter flush.
  const parents = opts.thread ? page.items.map((p) => p.id) : [];
  if (!parents.length) return page;
  const rows = await many<{ id: string }>(
    db,
    `SELECT id FROM (
       SELECT id, ROW_NUMBER() OVER (PARTITION BY reply_to ORDER BY id) AS n FROM posts
        WHERE reply_to IN (SELECT value FROM json_each(?)) AND status = 'published' AND author_id NOT IN (SELECT value FROM json_each(?)))
     WHERE n <= ? ORDER BY id`,
    JSON.stringify(parents),
    ex,
    THREAD_REPLIES,
  );
  const nested = await hydrate(ctx, rows.map((r) => r.id));
  return { ...page, items: page.items.map((p) => ({ ...p, thread: nested.filter((r) => r.replyTo === p.id) })) };
}

/**
 * A public post shared to a Story (board Share): its first picture, which must have passed the scan, plus what the
 * card on top shows. The picture is not claimed: the post keeps owning it.
 */
export async function storyCard(ctx: Ctx, postId: string, viewerId: string): Promise<{ media: { key: string; width: number; height: number }; nsfw: boolean; username: string; displayName: string; text: string }> {
  const p = await visiblePost(ctx, postId, viewerId);
  if (p.visibility !== "public" || p.author_private) throw new AppError("not_found");
  const row = await one<{ media: string; nsfw: number; text: string }>(ctx.db.get("content"), "SELECT media, nsfw, text FROM posts WHERE id = ?", postId);
  const image = row ? (JSON.parse(row.media) as StoredMedia[]).find((m) => m.kind === "image") : undefined;
  if (!row || !image) throw new AppError("story_post_no_image");
  const [scanned, author] = await Promise.all([
    one<{ ok: number }>(ctx.db.get("content"), "SELECT 1 AS ok FROM media WHERE key = ? AND status = 'ready' AND (moderation IS NULL OR moderation = 'ok')", image.key),
    accounts.byId(ctx, p.author_id),
  ]);
  if (!scanned || !author?.username) throw new AppError("story_post_no_image");
  return { media: { key: image.key, width: image.width, height: image.height }, nsfw: !!row.nsfw, username: author.username, displayName: author.display_name, text: row.text.slice(0, 140) };
}

/** Notification thumbnails: the first image (or a video's poster) of each published post */
export async function thumbnails(ctx: Ctx, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const rows = await many<{ id: string; media: string }>(ctx.db.get("content"), `SELECT id, media FROM posts WHERE id IN (SELECT value FROM json_each(?)) AND status = 'published' AND media <> '[]'`, JSON.stringify(ids));
  for (const r of rows) {
    const m = (JSON.parse(r.media) as StoredMedia[])[0];
    const key = m ? (m.kind === "video" ? m.poster : m.key) : undefined;
    if (key) out.set(r.id, ctx.media.publicUrl(key));
  }
  return out;
}

const NEARBY_KM = 25;
const NEARBY_DAYS = 30;

/**
 * Explore "Nearby": public posts of the last NEARBY_DAYS with a picked place within about NEARBY_KM of the given
 * point (a bounding box), newest first. The point comes from the browser and is not stored. Cursor = post id
 */
export async function nearby(ctx: Ctx, lat: number, lng: number, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const dLat = NEARBY_KM / 111;
  const dLng = NEARBY_KM / (111 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx);
  const floor = idFloor(ctx.now - NEARBY_DAYS * 86_400_000);
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string }>(
          db,
          `SELECT p.id FROM posts p INDEXED BY posts_geo
            WHERE p.lat IS NOT NULL AND p.lat BETWEEN ? AND ? AND p.lng BETWEEN ? AND ? AND ${PUBLIC_POSTS} AND p.kind IN ('post', 'quote') AND p.id > ? ${c ? "AND p.id < ?" : ""}
            ORDER BY p.id DESC LIMIT ?`,
          lat - dLat,
          lat + dLat,
          lng - dLng,
          lng + dLng,
          ex,
          floor,
          ...(c ? [c[0], n] : [n]),
        )
      ).map((r) => ({ id: r.id, key: [r.id] })),
    cursor,
    limit,
  );
}

/**
 * Profile "Likes" tab: gated by the liker's privacy and their "private likes" setting, then each post by its author's. Removed posts and blocked or
 * muted authors are dropped in SQL; private authors are left to hydrate. Cursor = (liked at, post id)
 */
export async function likedBy(ctx: Ctx, accountId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const rel = await graph.assertCanView(ctx, accountId);
  if (!rel.manages && (await one<{ likes_private: number }>(ctx.db.get("core"), "SELECT likes_private FROM accounts WHERE id = ?", accountId))?.likes_private) throw new AppError("likes_private");
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx);
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string; created_at: number }>(
          db,
          `SELECT l.post_id AS id, l.created_at FROM likes l INDEXED BY likes_account_time JOIN posts p ON p.id = l.post_id
            WHERE l.account_id = ? AND p.status = 'published' AND p.author_id NOT IN (SELECT value FROM json_each(?))
              ${c ? "AND (l.created_at, l.post_id) < (?, ?)" : ""} ORDER BY l.created_at DESC, l.post_id DESC LIMIT ?`,
          ...(c ? [accountId, ex, Number(c[0]), c[1], n] : [accountId, ex, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.created_at, r.id] })),
    cursor,
    limit,
  );
}

/** Own profile "Bookmarks" tab, newest first. Cursor = (saved at, post id) */
export async function bookmarks(ctx: Ctx, accountId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx, accountId);
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string; created_at: number }>(
          db,
          `SELECT b.post_id AS id, b.created_at FROM bookmarks b INDEXED BY bookmarks_account_time JOIN posts p ON p.id = b.post_id
            WHERE b.account_id = ? AND p.status = 'published' AND p.author_id NOT IN (SELECT value FROM json_each(?))
              ${c ? "AND (b.created_at, b.post_id) < (?, ?)" : ""} ORDER BY b.created_at DESC, b.post_id DESC LIMIT ?`,
          ...(c ? [accountId, ex, Number(c[0]), c[1], n] : [accountId, ex, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.created_at, r.id] })),
    cursor,
    limit,
  );
}

/** Pin a published top-level post to its author's profile (replacing the pinned one), or unpin it. */
export async function pin(ctx: Ctx, actorId: string, postId: string, on: boolean): Promise<void> {
  const p = await one<{ author_id: string; kind: PostRow["kind"]; status: string }>(ctx.db.get("content"), "SELECT author_id, kind, status FROM posts WHERE id = ?", postId);
  if (!p || p.status !== "published" || p.kind === "reply") throw new AppError("not_found");
  if (!(await accounts.canConfigure(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  const core = ctx.db.get("core");
  if (on) await run(core, "UPDATE accounts SET pinned_post_id = ?, updated_at = ? WHERE id = ?", postId, ctx.now, p.author_id);
  else await run(core, "UPDATE accounts SET pinned_post_id = NULL, updated_at = ? WHERE id = ? AND pinned_post_id = ?", ctx.now, p.author_id, postId);
}

/** Whether the recipient's content filter drops a reply notification (muted words, hidden kinds, NSFW). */
export async function notificationFiltered(ctx: Ctx, recipientId: string, kind: string, actorId: string, subjectId: string): Promise<boolean> {
  if (kind !== "reply") return false;
  const filter = await accounts.contentFilter(ctx, recipientId);
  if (!filter.words.length && !filter.kinds.size && filter.nsfw !== "hide") return false;
  const [post, actor] = await Promise.all([
    one<{ text: string; nsfw: number; media: string }>(ctx.db.get("content"), "SELECT text, nsfw, media FROM posts WHERE id = ?", subjectId),
    one<{ kind: string }>(ctx.db.get("core"), "SELECT kind FROM accounts WHERE id = ?", actorId),
  ]);
  if (!post) return false;
  return accounts.filteredPost(filter, { text: post.text, nsfw: !!post.nsfw, byCharacter: actor?.kind === "character", video: (JSON.parse(post.media) as StoredMedia[]).some((m) => m.kind === "video") });
}

/**
 * Trending by score (recomputed by a cron job), for anonymous viewers and as the recommender's fallback. Public: no
 * private authors, not even followed ones. Boosted posts are left out (bought reach is only shown in labeled promoted
 * slots) and so is NSFW, since an anonymous viewer has no verified age. Cursor = (score, id)
 */
export async function trending(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx);
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string; score: number }>(
          db,
          `SELECT p.id, p.score FROM posts p INDEXED BY posts_trending WHERE ${PUBLIC_POSTS} AND p.kind IN ('post', 'quote')
            AND (p.boost_until IS NULL OR p.boost_until <= ?) ${c ? "AND (p.score, p.id) < (?, ?)" : ""} ORDER BY p.score DESC, p.id DESC LIMIT ?`,
          ...(c ? [ex, ctx.now, Number(c[0]), c[1], n] : [ex, ctx.now, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.score, r.id] })),
    cursor,
    limit,
  );
}

/** Public post search, best match first; exclusions are applied inside the ranked query so the result is full */
export async function search(ctx: Ctx, q: string, limit: number): Promise<PostView[]> {
  const match = ftsQuery(q);
  if (!match) return [];
  const ex = await graph.excludedAuthors(ctx);
  const rows = await many<{ id: string }>(
    ctx.db.get("content"),
    `SELECT p.id FROM posts_fts JOIN posts p ON p.rowid = posts_fts.rowid WHERE posts_fts MATCH ? AND ${PUBLIC_POSTS} ORDER BY posts_fts.rank LIMIT ?`,
    match,
    ex,
    limit,
  );
  return hydrate(ctx, rows.map((r) => r.id));
}

/** Promoted slots read boost_until (boost module); null when the boost ends */
export async function setBoostUntil(ctx: Ctx, postId: string, until: number | null): Promise<void> {
  await run(ctx.db.primary("content"), "UPDATE posts SET boost_until = ? WHERE id = ?", until, postId);
}

// Content queue: scheduled posts, drafts, generated drafts waiting for review, and generated drafts in (or blocked by)
// the AI check.

export interface QueueRow {
  id: string;
  author_id: string;
  text: string;
  media: string;
  nsfw: number;
  status: "scheduled" | "draft" | "published";
  review: number;
  ai_status: "pending" | "flagged" | null;
  ai_labels: string | null;
  publish_at: number | null;
  reply_to: string | null;
  picture_gen: "running" | "failed" | null;
  created_at: number;
}

const QUEUE_COLS = "id, author_id, text, media, nsfw, status, review, ai_status, ai_labels, publish_at, reply_to, picture_gen, created_at";

/**
 * One queue tab for the given authors (the caller has checked the viewer manages them).
 * Pending review is first in, first out; scheduled is by planned time; drafts and published are newest first.
 */
export async function queue(ctx: Ctx, authorIds: string[], tab: QueueTab, cursor: string | undefined, limit: number): Promise<Page<QueueItem>> {
  if (!authorIds.length) return { items: [], next: null };
  const c = decodeCursor(cursor);
  const authors = `author_id IN (SELECT value FROM json_each(?))`;
  let sql: string;
  let args: unknown[];
  if (tab === "scheduled") {
    sql = `SELECT ${QUEUE_COLS} FROM posts WHERE ${authors} AND status = 'scheduled' ${c ? "AND (publish_at, id) > (?, ?)" : ""} ORDER BY publish_at, id LIMIT ?`;
    args = c ? [Number(c[0]), c[1]] : [];
  } else {
    const where = { pending: "status = 'draft' AND review = 1", drafts: "status = 'draft' AND review = 0", published: "status = 'published' AND kind <> 'reply'" }[tab];
    const asc = tab === "pending";
    sql = `SELECT ${QUEUE_COLS} FROM posts WHERE ${authors} AND ${where} ${c ? `AND id ${asc ? ">" : "<"} ?` : ""} ORDER BY id ${asc ? "ASC" : "DESC"} LIMIT ?`;
    args = c ? [c[0]] : [];
  }
  const rows = await many<QueueRow>(ctx.db.get("content"), sql, JSON.stringify(authorIds), ...args, limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const items = await queueItems(ctx, page);
  const next = rows.length > limit && last ? encodeCursor(tab === "scheduled" ? [last.publish_at ?? 0, last.id] : [last.id]) : null;
  return { items, next };
}

async function queueItems(ctx: Ctx, rows: QueueRow[]): Promise<QueueItem[]> {
  const people = await accounts.summaries(ctx, rows.map((r) => r.author_id));
  return rows.flatMap((r): QueueItem[] => {
    const author = people.get(r.author_id);
    if (!author) return [];
    const at = r.status === "published" ? r.created_at : r.publish_at;
    return [
      {
        id: r.id,
        author,
        text: r.text,
        media: mediaViews(ctx, r.media),
        nsfw: !!r.nsfw,
        status: r.status,
        review: !!r.review,
        ai: r.ai_status ? { status: r.ai_status, labels: r.ai_labels ? (JSON.parse(r.ai_labels) as string[]) : [] } : null,
        publishAt: at === null ? null : new Date(at).toISOString(),
        picture: r.picture_gen === "running" ? "generating" : r.picture_gen,
      },
    ];
  });
}

/** One queued post (scheduled or draft) of an author the actor manages, for the queue editor */
export async function queueItem(ctx: Ctx, actorId: string, postId: string): Promise<QueueItem> {
  const p = await one<QueueRow>(ctx.db.get("content"), `SELECT ${QUEUE_COLS} FROM posts WHERE id = ? AND status IN ('scheduled', 'draft')`, postId);
  if (!p || !(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("not_found");
  const [item] = await queueItems(ctx, [p]);
  if (!item) throw new AppError("not_found");
  return item;
}

/** Generated drafts waiting for review, per author */
export async function pendingCounts(ctx: Ctx, authorIds: string[]): Promise<Map<string, number>> {
  if (!authorIds.length) return new Map();
  const rows = await many<{ author_id: string; n: number }>(
    ctx.db.get("content"),
    `SELECT author_id, COUNT(*) AS n FROM posts WHERE author_id IN (SELECT value FROM json_each(?)) AND status = 'draft' AND review = 1 GROUP BY author_id`,
    JSON.stringify(authorIds),
  );
  return new Map(rows.map((r) => [r.author_id, r.n]));
}

/** Generated drafts not yet live, per author: waiting for review, in the AI check, or flagged by it */
export async function backlogCounts(ctx: Ctx, authorIds: string[]): Promise<Map<string, number>> {
  if (!authorIds.length) return new Map();
  const rows = await many<{ author_id: string; n: number }>(
    ctx.db.get("content"),
    `SELECT author_id, COUNT(*) AS n FROM posts WHERE author_id IN (SELECT value FROM json_each(?)) AND status = 'draft' AND (review = 1 OR ai_status IS NOT NULL) GROUP BY author_id`,
    JSON.stringify(authorIds),
  );
  return new Map(rows.map((r) => [r.author_id, r.n]));
}

/** A queued post the actor may change: scheduled or draft, of an author it manages, not in the AI check */
export async function queued(ctx: Ctx, actorId: string, postId: string): Promise<QueueRow> {
  // A stale replica read is harmless: every write below is conditional on the queued status.
  const p = await one<QueueRow>(ctx.db.get("content"), `SELECT ${QUEUE_COLS} FROM posts WHERE id = ? AND status IN ('scheduled', 'draft')`, postId);
  if (!p) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  // The verdict applies to the text that was sent for checking.
  if (p.ai_status === "pending") throw new AppError("conflict", "AI check in progress");
  return p;
}

export interface QueuePatch {
  text?: string;
  nsfw?: boolean;
  /** Planned time; null unschedules (a scheduled post goes back to drafts) */
  publishAt?: number | null;
  /** Media, claimed like on create; ones left out are released */
  media?: StoredMedia[];
  visibility?: PostVisibility;
  replyPolicy?: ReplyPolicy;
  sound?: string | null;
  location?: string | null;
  /** Sent with location; a location without it is a typed label */
  place?: PlaceRef | null;
  /** Replaces the media with this picture of the author (unused, scanned); ignored when media is given */
  pictureKey?: string;
}

export async function updateQueued(ctx: Ctx, actorId: string, postId: string, input: QueuePatch): Promise<void> {
  const p = await queued(ctx, actorId, postId);
  const patch = input.pictureKey && !input.media ? { ...input, media: [await authorPicture(ctx, p.author_id, input.pictureKey)] } : input;
  const text = patch.text ?? p.text;
  const images = patch.media ?? (JSON.parse(p.media) as StoredMedia[]);
  if ((patch.text !== undefined || patch.media !== undefined) && !text.trim() && !images.length) throw new AppError("bad_request", "empty post");
  if (patch.publishAt != null && patch.publishAt <= ctx.now) throw new AppError("bad_request", "publish time is in the past");
  // A reply keeps its parent's audience.
  if ((patch.visibility !== undefined || patch.replyPolicy !== undefined) && p.reply_to) throw new AppError("bad_request");
  if (patch.sound) await stories.sound(ctx, patch.sound);
  let stored: StoredMedia[] | null = null;
  if (patch.media) {
    // The media are the author's own: a Character's queue is edited by the people who run it.
    // A Short keeps its video
    if ((await one<{ short: number }>(ctx.db.get("content"), "SELECT short FROM posts WHERE id = ?", postId))?.short) throw new AppError("bad_request", "a Short keeps its video");
    assertMedia(p.author_id, patch.media, false);
    await media.claimForPost(ctx, p.author_id, postId, patch.media);
    stored = await storedMedia(ctx, patch.media);
  }
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (patch.text !== undefined) sets.push("text = ?"), vals.push(patch.text);
  if (patch.nsfw !== undefined) sets.push("nsfw = ?"), vals.push(patch.nsfw ? 1 : 0);
  if (patch.media !== undefined) sets.push("media = ?", "picture_gen = NULL"), vals.push(JSON.stringify(stored));
  if (patch.visibility !== undefined) sets.push("visibility = ?"), vals.push(patch.visibility);
  if (patch.replyPolicy !== undefined) sets.push("reply_policy = ?"), vals.push(patch.replyPolicy);
  if (patch.sound !== undefined) sets.push("sound_id = ?"), vals.push(patch.sound);
  if (patch.location !== undefined) {
    sets.push("location = ?", "place_id = ?", "lat = ?", "lng = ?");
    vals.push(patch.location?.trim() || null, ...placeCols(patch.location, patch.place));
  }
  if (patch.publishAt !== undefined) {
    sets.push("publish_at = ?");
    vals.push(patch.publishAt);
    if (p.status === "scheduled" && patch.publishAt === null) sets.push("status = 'draft'");
  }
  if (!sets.length) return;
  const r = await run(
    ctx.db.get("content"),
    `UPDATE posts SET ${sets.join(", ")}, updated_at = ? WHERE id = ? AND status IN ('scheduled', 'draft') AND ai_status IS NOT 'pending'`,
    ...vals,
    ctx.now,
    postId,
  );
  if (!r.meta.changes) throw new AppError("conflict", "already published");
}

/** One of the author's own pictures that passed the scan and is free, or already on this post */
async function authorPicture(ctx: Ctx, authorId: string, key: string): Promise<StoredMedia> {
  const m = await one<{ width: number | null; height: number | null }>(
    ctx.db.get("content"),
    "SELECT width, height FROM media WHERE key = ? AND owner_id = ? AND kind = 'image' AND status = 'ready' AND (moderation IS NULL OR moderation = 'ok')",
    key,
    authorId,
  );
  if (!m) throw new AppError("forbidden");
  return { key, kind: "image", width: m.width ?? 0, height: m.height ?? 0 };
}

/**
 * Regenerating a queued post's picture (character.repicture): marks it running; false when a run is already going.
 * The job puts the new picture in with setGeneratedPicture.
 */
export async function markRepicture(ctx: Ctx, postId: string): Promise<boolean> {
  const r = await run(
    ctx.db.primary("content"),
    "UPDATE posts SET picture_gen = 'running' WHERE id = ? AND status IN ('scheduled', 'draft') AND ai_status IS NOT 'pending' AND picture_gen IS NOT 'running'",
    postId,
  );
  return r.meta.changes === 1;
}

/** A queued post whose picture the job regenerates: its author and text, while the run is still wanted */
export async function repictureTarget(ctx: Ctx, postId: string): Promise<{ authorId: string; text: string } | null> {
  const p = await one<{ author_id: string; text: string }>(
    ctx.db.primary("content"),
    "SELECT author_id, text FROM posts WHERE id = ? AND status IN ('scheduled', 'draft') AND picture_gen = 'running'",
    postId,
  );
  return p ? { authorId: p.author_id, text: p.text } : null;
}

/**
 * The regenerated picture replaces the post's media (the old ones are released); null marks the run failed. A post
 * published meanwhile keeps what it has, and the new picture stays among the author's unused pictures.
 */
export async function setGeneratedPicture(ctx: Ctx, postId: string, picture: GeneratedMedia | null): Promise<void> {
  const db = ctx.db.primary("content");
  if (!picture) {
    await run(db, "UPDATE posts SET picture_gen = 'failed' WHERE id = ? AND picture_gen = 'running'", postId);
    return;
  }
  const p = await one<{ author_id: string }>(
    db,
    "UPDATE posts SET media = ?, picture_gen = NULL, updated_at = ? WHERE id = ? AND status IN ('scheduled', 'draft') AND picture_gen = 'running' RETURNING author_id",
    JSON.stringify([picture]),
    ctx.now,
    postId,
  );
  // Claims the new picture and releases the ones it replaced
  if (p) await media.claimForPost(ctx, p.author_id, postId, [picture]);
}

export type ReleaseStatus = "published" | "scheduled" | "checking";

/**
 * Approve a draft or publish a queued post. A future planned time schedules it (unless immediately is set);
 * otherwise it is published now. Generated drafts (waiting for review, or flagged by the AI) go to the AI check
 * instead ("checking"), and applyScan publishes or schedules them on pass. Conditional on the queued status, so a
 * concurrent cron run or a second operator cannot publish it twice.
 */
export async function release(ctx: Ctx, actorId: string, postId: string, immediately: boolean): Promise<ReleaseStatus> {
  return releaseRow(ctx, await queued(ctx, actorId, postId), immediately);
}

type ReleaseRow = Pick<QueueRow, "id" | "author_id" | "publish_at" | "reply_to" | "review" | "ai_status">;

async function releaseRow(ctx: Ctx, p: ReleaseRow, immediately: boolean): Promise<ReleaseStatus> {
  const db = ctx.db.get("content");
  if (p.review || p.ai_status === "flagged") {
    const r = await run(
      db,
      "UPDATE posts SET status = 'draft', review = 0, ai_status = 'pending', ai_labels = NULL, publish_at = ?, updated_at = ? WHERE id = ? AND status IN ('scheduled', 'draft') AND ai_status IS NOT 'pending'",
      immediately ? null : p.publish_at,
      ctx.now,
      p.id,
    );
    if (!r.meta.changes) throw new AppError("conflict", "already published");
    await ctx.jobs.dispatch({ type: "moderation.scan", subject: "post", id: p.id });
    return "checking";
  }
  if (!immediately && p.publish_at !== null && p.publish_at > ctx.now) {
    const r = await run(db, "UPDATE posts SET status = 'scheduled', review = 0, updated_at = ? WHERE id = ? AND status IN ('scheduled', 'draft')", ctx.now, p.id);
    if (!r.meta.changes) throw new AppError("conflict", "already published");
    return "scheduled";
  }
  const r = await run(db, "UPDATE posts SET status = 'published', review = 0, created_at = ?, updated_at = ? WHERE id = ? AND status IN ('scheduled', 'draft')", ctx.now, ctx.now, p.id);
  if (!r.meta.changes) throw new AppError("conflict", "already published");
  await afterPublish(ctx, p.id, p.author_id, p.reply_to);
  return "published";
}

/** "Approve all" for the given authors (already checked by the caller); at most limit drafts per call */
export async function approveAll(ctx: Ctx, authorIds: string[], limit = 50): Promise<number> {
  if (!authorIds.length) return 0;
  const rows = await many<ReleaseRow>(
    ctx.db.get("content"),
    `SELECT id, author_id, publish_at, reply_to, review, ai_status FROM posts WHERE author_id IN (SELECT value FROM json_each(?)) AND status = 'draft' AND review = 1 ORDER BY id LIMIT ?`,
    JSON.stringify(authorIds),
    limit,
  );
  let n = 0;
  for (const r of rows) {
    const done = await releaseRow(ctx, r, false).catch((e: unknown) => {
      if (e instanceof AppError && e.code === "conflict") return null;
      throw e;
    });
    if (done) n++;
  }
  return n;
}

/**
 * Cron: publish scheduled posts that are due. Returns how many were published. Generated posts reach 'scheduled'
 * only after passing the AI check (gated ones stay 'draft'), so nothing here bypasses it.
 */
export async function publishDue(ctx: Ctx, limit = 200): Promise<number> {
  const db = ctx.db.get("content");
  const due = await many<{ id: string; author_id: string; reply_to: string | null }>(
    db,
    "SELECT id, author_id, reply_to FROM posts WHERE status = 'scheduled' AND publish_at <= ? ORDER BY publish_at LIMIT ?",
    ctx.now,
    limit,
  );
  if (!due.length) return 0;
  // Conditional on status: a post unscheduled or deleted since the select stays as it is.
  const results = await batch(
    db,
    due.map((p) => stmt(db, "UPDATE posts SET status = 'published', created_at = ?, updated_at = ? WHERE id = ? AND status = 'scheduled'", ctx.now, ctx.now, p.id)),
  );
  let n = 0;
  for (const [i, p] of due.entries()) {
    if (!results[i]?.meta.changes) continue;
    await afterPublish(ctx, p.id, p.author_id, p.reply_to);
    n++;
  }
  return n;
}

/** Rows the posts.privacy job rewrites per run */
export const PRIVACY_CHUNK = 500;

/**
 * posts.privacy job: copy the author's current privacy onto their posts, one bounded UPDATE per run. Reads the account
 * on the primary, so jobs from several quick toggles all converge on the latest value whatever order they run in.
 * Returns true when more rows remain (the caller enqueues the job again).
 */
export async function syncAuthorPrivacy(ctx: Ctx, authorId: string, chunk = PRIVACY_CHUNK): Promise<boolean> {
  const a = await one<{ is_private: number }>(ctx.db.primary("core"), "SELECT MAX(is_private, only_me) AS is_private FROM accounts WHERE id = ?", authorId);
  if (!a) return false;
  const r = await run(
    ctx.db.get("content"),
    "UPDATE posts SET author_private = ?1 WHERE rowid IN (SELECT rowid FROM posts INDEXED BY posts_author_privacy WHERE author_id = ?2 AND author_private <> ?1 LIMIT ?3)",
    a.is_private ? 1 : 0,
    authorId,
    chunk,
  );
  return r.meta.changes >= chunk;
}

/**
 * Repost (on) or undo it (off). Only public posts by public accounts can be reposted, since a repost carries the post
 * to the reposter's followers. A repost is a post row (kind 'repost') fanned out like a post; the original's count
 * moves through CounterShard. The partial unique index keeps one live repost per account and post, so a repeated
 * request changes nothing.
 */
export async function repost(ctx: Ctx, accountId: string, postId: string, on: boolean): Promise<void> {
  const db = ctx.db.get("content");
  if (!on) {
    const r = await run(db, "UPDATE posts SET status = 'removed', updated_at = ? WHERE author_id = ? AND repost_of = ? AND kind = 'repost' AND status = 'published'", ctx.now, accountId, postId);
    if (r.meta.changes) await ctx.realtime.bumpCounter(postId, "reposts", -1);
    return;
  }
  const p = await visiblePost(ctx, postId, accountId);
  if (p.kind === "repost") throw new AppError("not_found");
  if (p.visibility !== "public" || p.author_private) throw new AppError("forbidden");
  const id = newId(ctx.now);
  const r = await run(
    db,
    "INSERT OR IGNORE INTO posts (id, author_id, kind, repost_of, status, author_private, created_at, updated_at) VALUES (?, ?, 'repost', ?, 'published', ?, ?, ?)",
    id,
    accountId,
    postId,
    await authorPrivate(ctx, accountId),
    ctx.now,
    ctx.now,
  );
  if (!r.meta.changes) return;
  await ctx.realtime.bumpCounter(postId, "reposts", 1);
  const jobs: Parameters<Ctx["jobs"]["dispatchMany"]>[0] = [{ type: "fanout.post", postId: id, authorId: accountId, createdAt: ctx.now }];
  if (p.author_id !== accountId) {
    jobs.push({ type: "notify", accountId: p.author_id, kind: "repost", actorId: accountId, subjectId: postId }, { type: "recommend.signal", accountId, signal: "repost", subject: "post", id: postId });
  }
  await ctx.jobs.dispatchMany(jobs);
}

/** One post for its page, with whether the viewer can tip its author */
export async function detail(ctx: Ctx, postId: string): Promise<PostDetailView> {
  const [p] = await hydrate(ctx, [postId], { direct: true });
  if (!p) throw new AppError("not_found");
  const viewer = ctx.viewer?.id;
  const [tippable, replyable] = await Promise.all([
    viewer ? accounts.canManage(ctx, viewer, p.author.id).then(async (m) => !m && (await creator.status(ctx, p.author.id)) === "approved") : false,
    viewer ? canReply(ctx, p.id, viewer) : false,
  ]);
  return { ...p, tippable, canReply: replyable };
}

/** Posts shown above a reply; a deeper thread starts at the nearest ones */
const MAX_PARENTS = 50;

/**
 * Adds the posts a reply answers, up to the thread's first one. Read for every request, also when the post itself came
 * from the public snapshot: a parent taken down must not live on in its replies' snapshots.
 */
export async function withParents(ctx: Ctx, p: PostDetailView): Promise<PostDetailView> {
  if (!p.replyTo) return p;
  const rows = await many<{ id: string }>(
    ctx.db.get("content"),
    `WITH RECURSIVE up (id, reply_to, n) AS (
       SELECT id, reply_to, 1 FROM posts WHERE id = ?
       UNION ALL SELECT p.id, p.reply_to, up.n + 1 FROM up JOIN posts p ON p.id = up.reply_to WHERE up.n < ?)
     SELECT id FROM up ORDER BY n DESC`,
    p.replyTo,
    MAX_PARENTS,
  );
  const views = new Map((await hydrate(ctx, rows.map((r) => r.id))).map((v) => [v.id, v]));
  return { ...p, parents: rows.map((r) => views.get(r.id) ?? { id: r.id, unavailable: true }) };
}

/**
 * Tip on a post, paid to its author, who must be in the creator program (the same rules as Story tips). Managers
 * cannot tip the accounts they run. The idempotency key makes a retried request a no-op.
 */
export async function tip(ctx: Ctx, fromId: string, postId: string, points: number, note: string | null, idemKey: string): Promise<string> {
  const p = await visiblePost(ctx, postId, fromId);
  if (p.kind === "repost" || (await accounts.canManage(ctx, fromId, p.author_id))) throw new AppError("bad_request");
  await creator.requireCreator(ctx, p.author_id);
  return commerce.tip(ctx, fromId, p.author_id, points, { type: "post", id: postId }, note, idemKey);
}

/**
 * Change the audience of a published top-level post. Its replies carry a copy of the audience and are rewritten with
 * it (posts_root). The recommendation index drops or re-adds the post; search and topics read the column directly.
 */
export async function setVisibility(ctx: Ctx, actorId: string, postId: string, visibility: PostVisibility): Promise<void> {
  const db = ctx.db.get("content");
  const p = await one<{ author_id: string; kind: PostRow["kind"]; visibility: PostVisibility }>(db, "SELECT author_id, kind, visibility FROM posts WHERE id = ? AND status = 'published'", postId);
  if (!p || p.kind === "reply" || p.kind === "repost") throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  if (p.visibility === visibility) return;
  await batch(db, [
    stmt(db, "UPDATE posts SET visibility = ?, updated_at = ? WHERE id = ?", visibility, ctx.now, postId),
    stmt(db, "UPDATE posts SET visibility = ? WHERE root_id = ?", visibility, postId),
  ]);
  await ctx.jobs.dispatchMany([{ type: "recommend.index", subject: "post", id: postId }, { type: "public.refresh", subject: "post", id: postId }]);
}

/** A draft or scheduled post the actor manages, for the composer to resume (generated drafts stay in the content queue) */
export async function draft(ctx: Ctx, actorId: string, postId: string): Promise<DraftView> {
  const p = await one<QueueRow & { visibility: PostVisibility; reply_policy: ReplyPolicy; sound_id: string | null; location: string | null; place_id: string | null; lat: number | null; lng: number | null; quote_of: string | null; updated_at: number }>(
    ctx.db.get("content"),
    `SELECT ${QUEUE_COLS}, visibility, reply_policy, sound_id, location, place_id, lat, lng, quote_of, updated_at FROM posts WHERE id = ? AND status IN ('scheduled', 'draft') AND review = 0 AND ai_status IS NULL`,
    postId,
  );
  if (!p || p.status === "published") throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, p.author_id))) throw new AppError("forbidden");
  const author = (await accounts.summaries(ctx, [p.author_id])).get(p.author_id);
  if (!author) throw new AppError("not_found");
  const stored = JSON.parse(p.media) as StoredMedia[];
  const sound = p.sound_id ? ((await stories.soundCards(ctx, [p.sound_id])).get(p.sound_id) ?? null) : null;
  return {
    id: p.id,
    author,
    text: p.text,
    media: mediaViews(ctx, p.media).map((m, i) => ({ ...m, key: stored[i]!.key })),
    nsfw: !!p.nsfw,
    visibility: p.visibility,
    replyPolicy: p.reply_policy,
    sound,
    location: p.location,
    place: placeOf(p),
    quoteOf: p.quote_of,
    status: p.status,
    publishAt: p.publish_at === null ? null : new Date(p.publish_at).toISOString(),
    updatedAt: new Date(p.updated_at).toISOString(),
  };
}

export { fanInThreshold, following } from "./following.ts";
export { createShort, shortsByAuthor, shortsFollowing, shortViews, trendingShorts, type CreateShortInput } from "./shorts.ts";
export { mergePending, pendingDetail } from "./pending.ts";
