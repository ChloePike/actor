/**
 * Image spam scan: pictures people upload wait in `image_scan_queue`; the jobs Worker drains it every minute and reads
 * the text of up to `antispam.image_scan.batch` pictures per model call. The text goes through the rule-based
 * antispam.text scorer and a QR code counts as a link. A hit is handled like any spam block (takeDownMedia).
 */
import { run, many, one, placeholders, stmt, batch } from "@app/db";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as stories from "../stories/index.ts";
import { spamLabels } from "./spam.ts";

export interface ImageScanConfig { enabled: boolean; exempt: string[]; batch: number }

export async function imageScanConfig(ctx: Ctx): Promise<ImageScanConfig> {
  return { ...CONFIG_DEFAULTS["antispam.image_scan"], ...(await ctx.config.get<Partial<ImageScanConfig>>("antispam.image_scan", CONFIG_DEFAULTS["antispam.image_scan"])) };
}

/** Queue uploads for the scan (the keys are the uploader's own; generated pictures are gated elsewhere and skipped). */
export async function enqueueImageScans(ctx: Ctx, ownerId: string, keys: string[]): Promise<void> {
  const fresh = keys.filter((k) => !k.includes("/gen-"));
  if (!fresh.length) return;
  const db = ctx.db.get("content");
  await batch(db, fresh.map((k) => stmt(db, "INSERT OR IGNORE INTO image_scan_queue (key, owner_id, created_at) VALUES (?, ?, ?)", k, ownerId, ctx.now)));
}

export interface QueuedScan { key: string; ownerId: string; attempts: number }

/** The oldest queued uploads; the scan runs at most this many per minute */
export async function queuedImageScans(ctx: Ctx, limit: number): Promise<QueuedScan[]> {
  const rows = await many<{ key: string; owner_id: string; attempts: number }>(ctx.db.primary("content"), "SELECT key, owner_id, attempts FROM image_scan_queue ORDER BY created_at LIMIT ?", limit);
  return rows.map((r) => ({ key: r.key, ownerId: r.owner_id, attempts: r.attempts }));
}

export async function doneImageScans(ctx: Ctx, keys: string[]): Promise<void> {
  if (keys.length) await run(ctx.db.primary("content"), `DELETE FROM image_scan_queue WHERE key IN (${placeholders(keys.length)})`, ...keys);
}

/** One more try later for a picture the model's answer left out or garbled; dropped after MAX_ATTEMPTS */
export const MAX_ATTEMPTS = 3;
export async function retryImageScan(ctx: Ctx, key: string): Promise<void> {
  await run(ctx.db.primary("content"), "UPDATE image_scan_queue SET attempts = attempts + 1 WHERE key = ?", key);
  await run(ctx.db.primary("content"), "DELETE FROM image_scan_queue WHERE key = ? AND attempts >= ?", key, MAX_ATTEMPTS);
}

/** What to read for an upload: the picture, or a transcoded video's poster frame. null = nothing yet (a video still transcoding) or nothing to scan. */
export async function imageScanSource(ctx: Ctx, key: string): Promise<{ imageKey: string; ownerId: string; blocked: boolean; wait: boolean } | null> {
  const m = await one<{ kind: string; owner_id: string; status: string; moderation: string | null }>(ctx.db.primary("content"), "SELECT kind, owner_id, status, moderation FROM media WHERE key = ?", key);
  if (!m || m.moderation === "blocked") return null;
  if (m.kind === "image") return m.status === "failed" ? null : { imageKey: key, ownerId: m.owner_id, blocked: false, wait: false };
  if (m.kind === "video") return m.status === "ready" ? { imageKey: `${stories.hlsPrefix(key)}/poster.jpg`, ownerId: m.owner_id, blocked: false, wait: false } : m.status === "failed" ? null : { imageKey: "", ownerId: m.owner_id, blocked: false, wait: true };
  return null;
}

/** What the vision model read off a picture */
export interface ImageRead { text: string; qr: boolean }

/** ["spam"] when the picture's text scores as spam (antispam.text) or it shows a QR code, else [] */
export async function imageSpamLabels(ctx: Ctx, read: ImageRead): Promise<string[]> {
  return read.qr ? ["spam"] : spamLabels(ctx, read.text);
}
