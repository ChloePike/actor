/**
 * Uploads: the client gets a presigned URL and uploads straight to R2; bytes never pass through a Worker.
 * Videos are then queued for transcoding: a container (ffmpeg) writes HLS back to R2.
 */
import { AppError, episodeSourcePrefix, newId } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import * as moderation from "../moderation/index.ts";
import { hlsPrefix } from "../stories/index.ts";
import type { Ctx } from "../context.ts";

const LIMITS = {
  image: { maxBytes: 20 * 1024 * 1024, types: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"] },
  video: { maxBytes: 1024 * 1024 * 1024, types: ["video/mp4", "video/quicktime", "video/webm"] },
  audio: { maxBytes: 50 * 1024 * 1024, types: ["audio/mpeg", "audio/mp4", "audio/webm", "audio/ogg"] },
} as const;

async function presign(ctx: Ctx, ownerId: string, kind: keyof typeof LIMITS, contentType: string, bytes: number, prefix: string, bucket: "media" | "episodes") {
  const lim = LIMITS[kind];
  if (!(lim.types as readonly string[]).includes(contentType)) throw new AppError("bad_request", "unsupported file type");
  if (bytes > lim.maxBytes) throw new AppError("bad_request", "file too large");
  const ext = contentType.split("/")[1]!.replace("quicktime", "mov").replace("mpeg", "mp3");
  const key = `${prefix}${newId(ctx.now)}.${ext}`;
  await run(ctx.db.get("content"), "INSERT INTO media (key, owner_id, kind, bytes, created_at) VALUES (?, ?, ?, ?, ?)", key, ownerId, kind, bytes, ctx.now);
  const put = await ctx.media.presignPut({ key, contentType, maxBytes: lim.maxBytes, bucket });
  return { key, ...put };
}

/** User uploads (posts, Stories, avatars) go to the public media bucket under u/<ownerId>/. */
export function requestUpload(ctx: Ctx, ownerId: string, kind: keyof typeof LIMITS, contentType: string, bytes: number) {
  return presign(ctx, ownerId, kind, contentType, bytes, `u/${ownerId}/`, "media");
}

/**
 * Drama sources from the external studio go straight to the private episodes bucket: a paid episode's source must
 * never be publicly readable, not even while it is being transcoded or after a failed transcode.
 */
export function requestEpisodeSourceUpload(ctx: Ctx, ownerId: string, contentType: string, bytes: number) {
  return presign(ctx, ownerId, "video", contentType, bytes, episodeSourcePrefix(ownerId), "episodes");
}

/**
 * Called after upload: videos get transcoded, images get measured and scanned.
 * The transcode result is written over the target's media, so the target must already reference this key and be
 * manageable by the uploader. Episodes are attached only through partner ingest, never here.
 */
export async function complete(ctx: Ctx, ownerId: string, key: string, kind: "image" | "video" | "audio", target: { type: "post" | "story"; id: string } | { type: "chat" } | null) {
  if (!key.startsWith(`u/${ownerId}/`)) throw new AppError("forbidden");
  // A chat video (or a Character's library video) is transcoded before it is sent; the sender polls uploadStatus.
  if (target?.type === "chat") {
    if (kind === "video") await ctx.jobs.dispatch({ type: "media.transcode", key, ownerId, target: "chat", refId: key });
    return;
  }
  if (target) {
    const row =
      target.type === "story"
        ? await one<{ author_id: string }>(ctx.db.get("content"), "SELECT author_id FROM stories WHERE id = ? AND json_extract(media, '$.key') = ?", target.id, key)
        : await one<{ author_id: string }>(ctx.db.get("content"), "SELECT author_id FROM posts WHERE id = ? AND instr(media, ?) > 0", target.id, JSON.stringify(key));
    if (!row || !(await accounts.canManage(ctx, ownerId, row.author_id))) throw new AppError("forbidden");
  }
  // Videos are scanned by their poster frame once transcoding has produced it (see the transcode job).
  if (kind === "video" && target) await ctx.jobs.dispatch({ type: "media.transcode", key, ownerId, target: target.type, refId: target.id });
  else if (kind === "image") {
    await ctx.jobs.dispatch({ type: "media.image", key, ownerId });
    await queueScans(ctx, ownerId, [key]);
  }
}

/**
 * Scans queued for uploads a person claimed or completed: the image spam scan (text and QR codes in the picture, batched
 * and read by the minute cron) for every one, the AI check only when the item is a sampled one. Nothing waits for
 * either; they run in the jobs Worker.
 */
export async function queueScans(ctx: Ctx, ownerId: string, keys: string[], opts: { ai?: boolean } = {}): Promise<void> {
  if (!keys.length) return;
  const ai = opts.ai ?? (await moderation.sampled(ctx, ownerId));
  await moderation.enqueueImageScans(ctx, ownerId, keys);
  if (ai) await ctx.jobs.dispatchMany(keys.map((key) => ({ type: "moderation.scan" as const, subject: "media" as const, id: key })));
}

/** Result of the media.image job: pixel size read by the Images binding, or null when the file is not a readable image */
export async function recordImage(ctx: Ctx, key: string, info: { width: number; height: number } | null): Promise<void> {
  if (info) await run(ctx.db.get("content"), "UPDATE media SET status = 'ready', width = ?, height = ? WHERE key = ?", info.width, info.height, key);
  else await run(ctx.db.get("content"), "UPDATE media SET status = 'failed' WHERE key = ?", key);
}

/** Registry ref of a chat message's media; conversation ids never contain ':' */
export const messageRef = (conversationId: string, messageId: string) => `message:${conversationId}:${messageId}`;

/** Processing state of one of the account's uploads (a chat video is sent once it is ready). */
export async function uploadStatus(ctx: Ctx, ownerId: string, key: string): Promise<"uploaded" | "processing" | "ready" | "failed"> {
  const m = await one<{ status: "uploaded" | "processing" | "ready" | "failed"; moderation: string | null }>(ctx.db.get("content"), "SELECT status, moderation FROM media WHERE key = ? AND owner_id = ?", key, ownerId);
  if (!m) throw new AppError("not_found");
  return m.moderation === "blocked" ? "failed" : m.status;
}

/**
 * Chat media: images, transcoded videos and voice messages. Each must be the sender's own upload of the stated kind,
 * not used elsewhere and not blocked. It is claimed for the message, so a moderation block can find the message, and
 * an image is queued for the scan like a Story upload unless it already passed (a video was queued by its transcode).
 * Voice messages cannot be scanned as images; they are covered by reports. On a refusal nothing stays claimed.
 */
export async function claimForMessage(ctx: Ctx, senderId: string, ref: string, items: Array<{ key: string; kind: "image" | "video" | "audio" }>): Promise<void> {
  if (!items.length) return;
  const db = ctx.db.get("content");
  const results = await batch(
    db,
    items.map((m) =>
      stmt(
        db,
        "UPDATE media SET ref = ? WHERE key = ? AND owner_id = ? AND kind = ? AND ref IS NULL AND (moderation IS NULL OR moderation = 'ok') AND (kind <> 'video' OR status = 'ready')",
        ref,
        m.key,
        senderId,
        m.kind,
      ),
    ),
  );
  if (results.some((r) => r.meta.changes !== 1)) {
    await releaseMessage(ctx, ref);
    throw new AppError("media_in_use");
  }
  const unscanned = await many<{ key: string }>(db, "SELECT key FROM media WHERE ref = ? AND kind = 'image' AND moderation IS NULL", ref);
  await queueScans(ctx, senderId, unscanned.map((m) => m.key));
}

/** Undo claimForMessage when the message is not stored after all */
export async function releaseMessage(ctx: Ctx, ref: string): Promise<void> {
  await run(ctx.db.get("content"), "UPDATE media SET ref = NULL WHERE ref = ?", ref);
}

/** An unsent message: its media objects are deleted (the registry rows stay claimed, so the keys are never reused). */
export async function deleteForMessage(ctx: Ctx, ref: string): Promise<void> {
  const rows = await many<{ key: string; kind: string }>(ctx.db.get("content"), "SELECT key, kind FROM media WHERE ref = ?", ref);
  if (!rows.length) return;
  await ctx.jobs.dispatch({ type: "media.delete", keys: rows.map((r) => r.key), prefixes: rows.filter((r) => r.kind === "video").map((r) => hlsPrefix(r.key)) });
}

/** Registry ref of a post's images */
export const postRef = (postId: string) => `post:${postId}`;

/**
 * Post media, the same rules as chat media: each key must be the actor's own upload of the stated kind (a video
 * transcoded), not claimed by anything else and not blocked. Keys the post already holds are kept; keys it no longer
 * lists are released. A refusal undoes this call's claims. Images are queued for the image spam scan, and for the AI check when sampled; a block
 * then takes the post down. `untranscoded`: a video from the AI tool (`/gen-` key, an mp4 the provider made) may be
 * claimed before its transcode is done (Shorts play the original file until then).
 */
export async function claimForPost(ctx: Ctx, actorId: string, postId: string, items: Array<{ key: string; kind: "image" | "video" }>, opts: { untranscoded?: boolean } = {}): Promise<void> {
  const db = ctx.db.get("content");
  const ref = postRef(postId);
  const held = new Set((await many<{ key: string }>(db, "SELECT key FROM media WHERE ref = ?", ref)).map((m) => m.key));
  const kinds = new Map(items.map((m) => [m.key, m.kind]));
  const wanted = [...kinds.keys()];
  const added = wanted.filter((k) => !held.has(k));
  if (added.length) {
    const results = await batch(
      db,
      added.map((key) =>
        stmt(
          db,
          `UPDATE media SET ref = ? WHERE key = ? AND owner_id = ? AND kind = ? AND ref IS NULL AND (moderation IS NULL OR moderation = 'ok')
            AND (kind <> 'video' OR hls_key IS NOT NULL ${opts.untranscoded ? "OR instr(key, '/gen-') > 0" : ""})`,
          ref,
          key,
          actorId,
          kinds.get(key),
        ),
      ),
    );
    if (results.some((r) => r.meta.changes !== 1)) {
      await run(db, "UPDATE media SET ref = NULL WHERE ref = ? AND key IN (SELECT value FROM json_each(?))", ref, JSON.stringify(added));
      throw new AppError("media_in_use");
    }
  }
  const dropped = [...held].filter((k) => !wanted.includes(k));
  if (dropped.length) await run(db, "UPDATE media SET ref = NULL WHERE ref = ? AND key IN (SELECT value FROM json_each(?))", ref, JSON.stringify(dropped));
  if (!added.length) return;
  const unscanned = await many<{ key: string }>(db, "SELECT key FROM media WHERE ref = ? AND kind = 'image' AND moderation IS NULL AND key IN (SELECT value FROM json_each(?))", ref, JSON.stringify(added));
  await queueScans(ctx, actorId, unscanned.map((m) => m.key));
}

/**
 * What claimForPost would refuse, without claiming anything: an item that is not the actor's, is held by another
 * post, was blocked, or is a video that is not transcoded yet. Posts that publish through a queue use it, so the
 * request still answers these errors itself.
 */
export async function assertClaimable(ctx: Ctx, actorId: string, items: Array<{ key: string; kind: "image" | "video" }>, opts: { untranscoded?: boolean } = {}): Promise<void> {
  const kinds = new Map(items.map((m) => [m.key, m.kind]));
  if (!kinds.size) return;
  const ok = await many<{ key: string; kind: string }>(
    ctx.db.get("content"),
    `SELECT key, kind FROM media WHERE key IN (SELECT value FROM json_each(?)) AND owner_id = ? AND ref IS NULL AND (moderation IS NULL OR moderation = 'ok')
       AND (kind <> 'video' OR hls_key IS NOT NULL ${opts.untranscoded ? "OR instr(key, '/gen-') > 0" : ""})`,
    JSON.stringify([...kinds.keys()]),
    actorId,
  );
  if (ok.filter((r) => kinds.get(r.key) === r.kind).length !== kinds.size) throw new AppError("media_in_use");
}

/** A video's size and length, and its playlist and poster once transcoded */
export async function videoMeta(ctx: Ctx, key: string): Promise<{ hls: string | null; poster: string | null; width: number; height: number; durationMs: number | null } | null> {
  const m = await one<{ hls_key: string | null; width: number | null; height: number | null; duration_ms: number | null }>(
    ctx.db.get("content"),
    "SELECT hls_key, width, height, duration_ms FROM media WHERE key = ? AND kind = 'video'",
    key,
  );
  if (!m) return null;
  return { hls: m.hls_key, poster: m.hls_key ? `${hlsPrefix(key)}/poster.jpg` : null, width: m.width ?? 0, height: m.height ?? 0, durationMs: m.duration_ms };
}

/** A transcoded video's playlist and size, for the post that carries it */
export async function videoOf(ctx: Ctx, key: string): Promise<{ hls: string; poster: string; width: number; height: number } | null> {
  const m = await one<{ hls_key: string | null; width: number | null; height: number | null }>(ctx.db.get("content"), "SELECT hls_key, width, height FROM media WHERE key = ? AND kind = 'video'", key);
  return m?.hls_key ? { hls: m.hls_key, poster: `${hlsPrefix(key)}/poster.jpg`, width: m.width ?? 0, height: m.height ?? 0 } : null;
}

/** Undo claimForPost when the post is not stored after all */
export async function releasePost(ctx: Ctx, postId: string): Promise<void> {
  await run(ctx.db.get("content"), "UPDATE media SET ref = NULL WHERE ref = ?", postRef(postId));
}
