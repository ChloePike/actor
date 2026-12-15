/**
 * Shorts: vertical videos a Character's operator publishes as the Character (spec "Shorts production"). A Short is a
 * top-level post with `short = 1` and one video, so every post feature applies to it; this file holds what differs:
 * creation rules and the Shorts lists. The "For you" list is recommend.shortsForYou.
 */
import type { Page, PostView, PostVisibility, ShortAudio, ShortView } from "@app/contracts";
import { AppError } from "@app/core";
import { many, one } from "@app/db";
import type { Ctx } from "../context.ts";
import * as creator from "../creator/index.ts";
import * as graph from "../graph/index.ts";
import { collect, create, PUBLIC_POSTS } from "./index.ts";

export interface CreateShortInput {
  authorId: string;
  videoKey: string;
  coverKey?: string;
  text: string;
  nsfw: boolean;
  visibility: PostVisibility;
  audio: ShortAudio;
  sound?: { id: string; startMs: number };
  scheduledAt?: number;
}

/**
 * Publish (or schedule) a Short as a Character the actor runs. The video is the actor's own: a generated one, usable
 * while it is still transcoding (a transcode attempt that failed may still be retried), or a transcoded upload. Without a cover the picture a generated video started from
 * is used (already scanned, so it is not claimed).
 */
export async function createShort(ctx: Ctx, actorId: string, input: CreateShortInput): Promise<string> {
  const author = await one<{ kind: string }>(ctx.db.get("core"), "SELECT kind FROM accounts WHERE id = ?", input.authorId);
  if (author?.kind !== "character") throw new AppError("forbidden", "only Characters publish Shorts");
  if (input.audio === "sound" && !input.sound) throw new AppError("bad_request", "audio sound needs a sound");
  const video = await one<{ width: number | null; height: number | null }>(ctx.db.get("content"), "SELECT width, height FROM media WHERE key = ? AND owner_id = ? AND kind = 'video'", input.videoKey, actorId);
  if (!video) throw new AppError("not_found");
  // A generated video counts only while its generation stands: one whose transcode was given up on was refunded
  const generated = input.videoKey.includes("/gen-");
  const gen = generated
    ? await one<{ frame_key: string | null }>(
        ctx.db.get("core"),
        "SELECT frame_key FROM ai_generations WHERE account_id = ? AND kind = 'video' AND status = 'done' AND instr(items, ?) > 0 LIMIT 1",
        actorId,
        JSON.stringify(input.videoKey),
      )
    : null;
  if (generated && !gen) throw new AppError("not_found");
  const cover = input.coverKey ? { key: input.coverKey, claim: true } : gen?.frame_key ? { key: gen.frame_key, claim: false } : undefined;
  return create(ctx, actorId, {
    authorId: input.authorId,
    text: input.text,
    media: [{ key: input.videoKey, kind: "video", width: video.width ?? 0, height: video.height ?? 0 }],
    nsfw: input.nsfw,
    visibility: input.visibility,
    scheduledAt: input.scheduledAt,
    short: { audio: input.audio, sound: input.audio === "sound" ? input.sound : undefined, cover },
  });
}

/** Adds what the Shorts player needs beyond the post: whether the viewer can tip the author */
export async function shortViews(ctx: Ctx, page: Page<PostView>): Promise<Page<ShortView>> {
  const shorts = page.items.filter((p): p is PostView & { short: NonNullable<PostView["short"]> } => !!p.short);
  const viewer = ctx.viewer?.id;
  const creators = viewer ? await creator.approvedAmong(ctx, [...new Set(shorts.map((p) => p.author.id))]) : new Set<string>();
  return {
    items: shorts.map((p) => ({ ...p, tippable: creators.has(p.author.id) && p.author.id !== viewer && p.author.creator?.id !== viewer })),
    next: page.next,
  };
}

/** Profile Shorts tab, newest first; the audience rules of the profile Posts tab */
export async function shortsByAuthor(ctx: Ctx, authorId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const rel = await graph.assertCanView(ctx, authorId);
  const audiences = JSON.stringify(rel.manages ? ["public", "followers", "private"] : rel.following ? ["public", "followers"] : ["public"]);
  const db = ctx.db.get("content");
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string }>(
          db,
          `SELECT id FROM posts INDEXED BY posts_author_shorts WHERE author_id = ? AND short = 1 AND status = 'published' AND visibility IN (SELECT value FROM json_each(?)) ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
          ...(c ? [authorId, audiences, c[0], n] : [authorId, audiences, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.id] })),
    cursor,
    limit,
    { direct: true },
  );
}

/** Followed Characters read per page (Shorts come only from Characters), newest follows first */
const FOLLOWED_CAP = 500;

/** "Following": the newest Shorts of the Characters the viewer follows */
export async function shortsFollowing(ctx: Ctx, viewerId: string, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const followed = (
    await many<{ followee_id: string }>(
      ctx.db.get("core"),
      `SELECT f.followee_id FROM follows f JOIN accounts a ON a.id = f.followee_id
        WHERE f.follower_id = ? AND a.kind = 'character' AND a.status = 'active' ORDER BY f.created_at DESC LIMIT ${FOLLOWED_CAP}`,
      viewerId,
    )
  ).map((r) => r.followee_id);
  if (!followed.length) return { items: [], next: null };
  const db = ctx.db.get("content");
  const ids = JSON.stringify(followed);
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string }>(
          db,
          `SELECT id FROM posts INDEXED BY posts_author_shorts
            WHERE author_id IN (SELECT value FROM json_each(?)) AND short = 1 AND status = 'published' AND visibility <> 'private' ${c ? "AND id < ?" : ""}
            ORDER BY id DESC LIMIT ?`,
          ...(c ? [ids, c[0], n] : [ids, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.id] })),
    cursor,
    limit,
  );
}

/** Public Shorts by trending score, for signed-out viewers; NSFW and boosted ones left out as in posts.trending */
export async function trendingShorts(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<PostView>> {
  const db = ctx.db.get("content");
  const ex = await graph.excludedAuthors(ctx);
  return collect(
    ctx,
    async (c, n) =>
      (
        await many<{ id: string; score: number }>(
          db,
          `SELECT p.id, p.score FROM posts p INDEXED BY posts_shorts_trending WHERE ${PUBLIC_POSTS} AND p.short = 1 AND p.ai_status IS NULL
            AND p.nsfw = 0 AND (p.boost_until IS NULL OR p.boost_until <= ?) ${c ? "AND (p.score, p.id) < (?, ?)" : ""} ORDER BY p.score DESC, p.id DESC LIMIT ?`,
          ...(c ? [ex, ctx.now, Number(c[0]), c[1], n] : [ex, ctx.now, n]),
        )
      ).map((r) => ({ id: r.id, key: [r.score, r.id] })),
    cursor,
    limit,
  );
}
