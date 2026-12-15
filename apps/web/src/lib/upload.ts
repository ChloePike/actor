/**
 * Direct-to-R2 upload: presign through the API, PUT the bytes straight to storage, then tell the API what the
 * file is attached to (videos get transcoded for that target). Bytes never pass through a Worker.
 */
import { api, ApiError } from "./api.ts";

export interface UploadedMedia {
  key: string;
  kind: "image" | "video" | "audio";
  width: number;
  height: number;
  durationMs?: number;
}

export function mediaKind(file: File): "image" | "video" | "audio" | null {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  return null;
}

/** Pixel size (and duration for video) read locally, so the server never decodes media. */
export function probe(file: File): Promise<{ width: number; height: number; durationMs?: number }> {
  const url = URL.createObjectURL(file);
  const done = <T>(v: T) => (URL.revokeObjectURL(url), v);
  return new Promise((resolve, reject) => {
    if (mediaKind(file) === "video") {
      const v = document.createElement("video");
      v.preload = "metadata";
      // Recorded WebM often reports an infinite duration; the transcode job measures the real one.
      v.onloadedmetadata = () => resolve(done({ width: v.videoWidth, height: v.videoHeight, durationMs: Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : undefined }));
      v.onerror = () => reject(done(new ApiError(400, "bad_request", "unreadable video")));
      v.src = url;
    } else {
      const img = new Image();
      img.onload = () => resolve(done({ width: img.naturalWidth, height: img.naturalHeight }));
      img.onerror = () => reject(done(new ApiError(400, "bad_request", "unreadable image")));
      img.src = url;
    }
  });
}

/** `path` = "/characters/:id/uploads" uploads as that Character (takeover chat images, its asset library). */
export async function upload(file: File, meta: { width: number; height: number; durationMs?: number }, signal?: AbortSignal, path = "/me/uploads"): Promise<UploadedMedia> {
  const kind = mediaKind(file);
  if (!kind) throw new ApiError(400, "bad_request", "unsupported file type");
  const put = await api<{ key: string; url: string; headers: Record<string, string> }>(path, {
    method: "POST",
    body: { kind, contentType: file.type, bytes: file.size },
    signal,
  });
  const res = await fetch(put.url, { method: "PUT", headers: put.headers, body: file, signal });
  if (!res.ok) throw new ApiError(res.status, "upload_failed", res.statusText);
  return { key: put.key, kind, ...meta };
}

/** Without a target (avatars, banners) the image is only processed and scanned. `as`: a Character's upload. */
export function completeUpload(media: UploadedMedia, target?: { type: "post" | "story"; id: string } | { type: "chat" }, as?: string): Promise<void> {
  return api("/me/uploads/complete", { method: "POST", body: { key: media.key, kind: media.kind, target, as } });
}

const POLL_MS = 3000;
const POLL_LIMIT_MS = 10 * 60_000;

/**
 * A chat or library video is sent once transcoded: completes the upload for chat, then waits until the transcode
 * is ready. Rejects when it failed (or was blocked) or takes too long.
 */
export async function transcoded(media: UploadedMedia, as?: string, signal?: AbortSignal): Promise<void> {
  await completeUpload(media, { type: "chat" }, as);
  const started = Date.now();
  const q = `/me/uploads/status?key=${encodeURIComponent(media.key)}${as ? `&as=${encodeURIComponent(as)}` : ""}`;
  for (;;) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    signal?.throwIfAborted();
    const { status } = await api<{ status: string }>(q, { signal });
    if (status === "ready") return;
    if (status === "failed" || Date.now() - started > POLL_LIMIT_MS) throw new ApiError(422, "upload_failed", status);
  }
}
