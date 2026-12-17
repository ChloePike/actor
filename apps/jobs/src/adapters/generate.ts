import { AppError, MEDIA_CACHE_CONTROL, newId } from "@app/core";
import { run } from "@app/db";
import * as characters from "@app/domain/characters";
import * as commerce from "@app/domain/commerce";
import { blockingLabels, logBlock } from "@app/domain/moderation";
import type { GeneratedMedia } from "@app/domain/posts";
import type { GeneratedFile } from "@app/model";
import type { jobCtx } from "../ctx.ts";
import { imageModerator, mediaFor, modelFor } from "./ai.ts";

type Ctx = ReturnType<typeof jobCtx>;

/** Longest side of the copy sent to the image classifier */
const SCAN_SIZE = 768;

/** What generated pictures of a Character keep: its reference pictures, locked art style and described look. */
export interface Look {
  characterId: string;
  ownerId: string;
  timeZone: string;
  refImages: string[];
  styleLock: string;
  appearance: string;
}

export const hasLook = (l: Look) => l.refImages.length > 0 || !!l.appearance.trim();

export function lookPrompt(l: Look, scene: string): string {
  return [l.styleLock && `Art style, keep it exactly: ${l.styleLock}.`, l.appearance && `The same character every time: ${l.appearance}.`, scene].filter(Boolean).join(" ");
}

export async function generationPoints(ctx: Ctx): Promise<{ image: number; video: number }> {
  return { image: 10, video: 150, ...(await ctx.config.get<Partial<{ image: number; video: number }>>("character.generation_points", {})) };
}

/** Bytes of a generated file: inline, a data: URL, or a short-lived link copied at once. */
export async function fileBytes(f: GeneratedFile): Promise<Uint8Array> {
  if (f.bytes) return f.bytes;
  if (!f.url) throw new Error("generated file has no content");
  if (f.url.startsWith("data:")) return Uint8Array.from(atob(f.url.slice(f.url.indexOf(",") + 1)), (c) => c.charCodeAt(0));
  const res = await fetch(f.url);
  if (!res.ok) throw new Error(`generated file fetch failed: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

const stream = (bytes: Uint8Array) => new Response(bytes).body!;

/** The image classifier on a downscaled copy: the labels that cross their threshold (none = allowed) */
export async function imageLabels(env: Env, ctx: Ctx, bytes: Uint8Array): Promise<string[]> {
  const small = await env.IMAGES.input(stream(bytes)).transform({ width: SCAN_SIZE, height: SCAN_SIZE, fit: "scale-down" }).output({ format: "image/jpeg", quality: 80, anim: false });
  const dataUrl = `data:image/jpeg;base64,${await new Response(small.image({ encoding: "base64" })).text()}`;
  return blockingLabels(ctx, await imageModerator(await modelFor(env, ctx.config)).check({ kind: "image", content: dataUrl }));
}

/**
 * imageLabels as a yes/no; blocks are logged without a takedown record or review: a generated file that fails never
 * went live.
 */
export async function imageAllowed(env: Env, ctx: Ctx, bytes: Uint8Array, subjectId: string, ownerId: string): Promise<boolean> {
  const blocked = await imageLabels(env, ctx, bytes);
  if (blocked.length) await logBlock(ctx, "media", subjectId, ownerId, blocked, { strike: false });
  return !blocked.length;
}

/** Key of a generated file stored as the owner's upload */
export function generatedKey(ownerId: string, kind: "image" | "video", contentType: string, now: number): string {
  const ext = kind === "video" ? "mp4" : contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";
  return `u/${ownerId}/gen-${newId(now)}.${ext}`;
}

/** Stores a scanned file as the Character's own upload (so takedowns and its library cover it). */
export async function storeMedia(env: Env, ctx: Ctx, characterId: string, bytes: Uint8Array, kind: "image" | "video", contentType: string, size: { width: number; height: number; durationMs?: number }): Promise<string> {
  const key = generatedKey(characterId, kind, contentType, ctx.now);
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType, cacheControl: MEDIA_CACHE_CONTROL } });
  await run(
    ctx.db.get("content"),
    "INSERT OR IGNORE INTO media (key, owner_id, kind, bytes, width, height, duration_ms, status, moderation, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', 'ok', ?)",
    key, characterId, kind, bytes.length, size.width, size.height, size.durationMs ?? null, ctx.now,
  );
  return key;
}

/** Charges the owner; false when the balance is short. A retried job with the same key is not charged twice. */
export async function charge(ctx: Ctx, look: Look, points: number, idemKey: string): Promise<boolean> {
  if (points <= 0) return true;
  try {
    await commerce.spend(ctx, look.ownerId, points, "generation", { type: "character", id: look.characterId }, `gen:${idemKey}`);
    return true;
  } catch (e) {
    if (e instanceof AppError && e.code === "payment_required") {
      // Board SetNotif "low points": the owner learns why the Character's pictures stopped (the hub keeps one a day)
      await ctx.jobs.dispatch({ type: "notify", accountId: look.ownerId, kind: "points_low", actorId: look.characterId, subjectId: look.characterId });
      return false;
    }
    if (String(e).includes("idem_key")) return true;
    throw e;
  }
}

/**
 * A picture of the Character for a post, Story or message: only within the daily cap and if the owner has the points
 * (checked before the provider is paid, charged once it passed the scan). `fanPaid`: a fan's asset request paid for
 * it, the owner is not charged. Null means go without.
 */
export async function generateImage(env: Env, ctx: Ctx, look: Look, scene: string, opts: { idemKey: string; size?: string; fanPaid?: boolean }): Promise<GeneratedMedia | null> {
  const [points, limits] = await Promise.all([generationPoints(ctx), characters.interactionLimits(ctx)]);
  if (!opts.fanPaid && (await commerce.balance(ctx, look.ownerId)).balance < points.image) return null;
  if (!(await characters.mayAct(ctx, look.characterId, "image", limits.imagesPerDay, look.timeZone))) return null;
  const media = await mediaFor(env, ctx.config, look.characterId);
  const references = look.refImages.map((k) => ctx.media.publicUrl(k));
  const file = await media.image({ purpose: references.length ? "image_ref" : "image", prompt: lookPrompt(look, scene), references, size: opts.size, idempotencyKey: opts.idemKey });
  const bytes = await fileBytes(file);
  if (!(await imageAllowed(env, ctx, bytes, `gen:${opts.idemKey}`, look.ownerId))) return null;
  if (!opts.fanPaid && !(await charge(ctx, look, points.image, opts.idemKey))) return null;
  const info = await env.IMAGES.info(stream(bytes)).catch(() => null);
  const size = info && "width" in info ? { width: info.width, height: info.height } : { width: 0, height: 0 };
  return { key: await storeMedia(env, ctx, look.characterId, bytes, "image", file.contentType, size), kind: "image", ...size };
}
