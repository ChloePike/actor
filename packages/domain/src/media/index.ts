/**
 * Uploads: the client gets a presigned URL and uploads straight to R2; bytes never pass through a Worker.
 * Videos are then queued for transcoding: a container (ffmpeg) writes HLS back to R2.
 */
import { AppError, newId } from "@app/core";
import { run } from "@app/db";
import type { Ctx } from "../context.ts";

const LIMITS = {
  image: { maxBytes: 20 * 1024 * 1024, types: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"] },
  video: { maxBytes: 1024 * 1024 * 1024, types: ["video/mp4", "video/quicktime", "video/webm"] },
  audio: { maxBytes: 50 * 1024 * 1024, types: ["audio/mpeg", "audio/mp4", "audio/webm", "audio/ogg"] },
} as const;

export async function requestUpload(ctx: Ctx, ownerId: string, kind: keyof typeof LIMITS, contentType: string, bytes: number) {
  const lim = LIMITS[kind];
  if (!(lim.types as readonly string[]).includes(contentType)) throw new AppError("bad_request", "unsupported file type");
  if (bytes > lim.maxBytes) throw new AppError("bad_request", "file too large");
  const ext = contentType.split("/")[1]!.replace("quicktime", "mov").replace("mpeg", "mp3");
  const key = `u/${ownerId}/${newId(ctx.now)}.${ext}`;
  await run(ctx.db.get("content"), "INSERT INTO media (key, owner_id, kind, bytes, created_at) VALUES (?, ?, ?, ?, ?)", key, ownerId, kind, bytes, ctx.now);
  const put = await ctx.media.presignPut({ key, contentType, maxBytes: lim.maxBytes });
  return { key, ...put };
}

/** Called after upload: videos get transcoded, images get processed and scanned */
export async function complete(ctx: Ctx, ownerId: string, key: string, kind: "image" | "video" | "audio", target: { type: "post" | "story" | "episode"; id: string } | null) {
  if (!key.startsWith(`u/${ownerId}/`)) throw new AppError("forbidden");
  if (kind === "video" && target) await ctx.jobs.dispatch({ type: "media.transcode", key, ownerId, target: target.type, refId: target.id });
  else await ctx.jobs.dispatch({ type: "media.image", key, ownerId });
  await ctx.jobs.dispatch({ type: "moderation.scan", subject: "media", id: key });
}
