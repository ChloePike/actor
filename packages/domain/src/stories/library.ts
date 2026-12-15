import type { LibraryItemView, Page } from "@app/contracts";
import { decodeCursor, encodeCursor } from "@app/core";
import { many } from "@app/db";
import type { Ctx } from "../context.ts";
import { hlsPrefix } from "./shared.ts";

/**
 * The composer's library: the actor's own processed uploads that a Story can reuse without claiming (see create),
 * newest first. Uploads owned by a Story or a chat message are left out: they are deleted with their owner.
 */
export async function library(ctx: Ctx, actorId: string, cursor: string | undefined, limit: number): Promise<Page<LibraryItemView>> {
  const c = decodeCursor(cursor);
  const rows = await many<{ key: string; kind: "image" | "video"; width: number | null; height: number | null; duration_ms: number | null; created_at: number }>(
    ctx.db.get("content"),
    `SELECT key, kind, width, height, duration_ms, created_at FROM media INDEXED BY media_owner_recent
      WHERE owner_id = ? AND ref IS NULL AND status = 'ready' AND (moderation IS NULL OR moderation = 'ok')
        AND (kind = 'image' OR (kind = 'video' AND hls_key IS NOT NULL)) AND key LIKE 'u/%'
        ${c ? "AND (created_at, key) < (?, ?)" : ""}
      ORDER BY created_at DESC, key DESC LIMIT ?`,
    actorId,
    ...(c ? [Number(c[0]), c[1], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      key: r.key,
      kind: r.kind,
      thumb: ctx.media.publicUrl(r.kind === "image" ? r.key : `${hlsPrefix(r.key)}/poster.jpg`),
      width: r.width ?? 0,
      height: r.height ?? 0,
      durationMs: r.duration_ms,
      createdAt: new Date(r.created_at).toISOString(),
    })),
    next: rows.length > limit && last ? encodeCursor([last.created_at, last.key]) : null,
  };
}
