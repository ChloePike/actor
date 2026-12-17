import { MediaKind } from "@app/contracts/realtime";
import { quarantineKey, type Job } from "@app/core";
import { one } from "@app/db";
import * as characters from "@app/domain/characters";
import * as chat from "@app/domain/chat";
import * as creation from "@app/domain/creation";
import { holdGenerated, keptForReview, logBlock } from "@app/domain/moderation";
import { mediaFor } from "../adapters/ai.ts";
import { fileBytes, generateImage, generatedKey, imageAllowed, imageLabels, type Look, lookPrompt, storeMedia } from "../adapters/generate.ts";
import { jobCtx } from "../ctx.ts";
import { lookOf, renderVideo } from "./character-content.ts";
import { persona } from "./character.ts";

type Ctx = ReturnType<typeof jobCtx>;

/**
 * What a generation keeps of a Character: its whole look for pictures and videos in its likeness; only the style lock
 * for look candidates, which are about finding a new face.
 */
async function lookFor(env: Env, g: creation.GenerationRow): Promise<Look | null> {
  if (!g.character_id) return null;
  const p = await persona(env, g.character_id);
  if (!p) return null;
  const look = lookOf(g.character_id, p);
  return g.kind === "look" ? { ...look, refImages: [], appearance: "" } : look;
}

const sceneOf = (g: creation.GenerationRow) =>
  g.kind !== "look"
    ? `${g.nsfw ? "" : "Keep it safe for work. "}${g.prompt}`
    : g.character_id
      ? `A reference picture of one character, face and upper body clearly visible, plain background. ${g.prompt}`
      : // An avatar from the creation wizard, before the Character exists
        `A profile picture of one character, face centered and clearly visible, simple background. ${g.nsfw ? "" : "Keep it safe for work. "}${g.prompt}`;

/**
 * A generated picture, scanned like any upload and stored as the requester's own; null when it failed or was blocked.
 * A blocked picture the requester asked for (not a video's first frame) goes to quarantine for staff review
 * (moderation.holdGenerated): released, it joins the results without a new charge.
 */
async function picture(env: Env, ctx: Ctx, g: creation.GenerationRow, look: Look | null, references: string[], size: string, idem: string, reviewable = true): Promise<creation.StoredItem | null> {
  const scene = sceneOf(g);
  try {
    const media = await mediaFor(env, ctx.config, g.character_id ?? undefined);
    const file = await media.image({ purpose: references.length ? "image_ref" : "image", prompt: look ? lookPrompt(look, scene) : scene, references, size, idempotencyKey: idem });
    const bytes = await fileBytes(file);
    const labels = await imageLabels(env, ctx, bytes);
    const info = labels.length && !(reviewable && keptForReview(labels)) ? null : await env.IMAGES.info(new Response(bytes).body!).catch(() => null);
    const dims = info && "width" in info ? { width: info.width, height: info.height } : { width: 0, height: 0 };
    if (labels.length) {
      if (reviewable && keptForReview(labels)) {
        const key = generatedKey(g.account_id, "image", file.contentType, ctx.now);
        await env.EPISODES.put(quarantineKey(key), bytes, { httpMetadata: { contentType: file.contentType } });
        await holdGenerated(ctx, { generationId: g.id, ownerId: g.account_id, item: { key, ...dims }, bytes: bytes.length }, labels);
      } else await logBlock(ctx, "media", idem, g.account_id, labels, { strike: false });
      return null;
    }
    return { key: await storeMedia(env, ctx, g.account_id, bytes, "image", file.contentType, dims), ...dims };
  } catch (e) {
    ctx.log.warn("creation.image_failed", { id: g.id, idem, err: String(e) });
    return null;
  }
}

/**
 * Pictures from the composer and look candidates from the studio (domain/creation): each one generated, scanned like
 * any upload and stored as the requester's own image, in the look of the chosen Character when there is one and from
 * the requester's own picture when one was picked (image-to-image). Pictures that fail or are blocked are refunded
 * by creation.finish.
 */
export async function image(env: Env, job: Extract<Job, { type: "creation.image" }>): Promise<void> {
  const ctx = jobCtx(env);
  const g = await creation.claim(ctx, job.id);
  if (!g) return;
  const look = await lookFor(env, g);
  const references = [g.source_key, ...(look?.refImages ?? [])].filter((k): k is string => !!k).map((k) => ctx.media.publicUrl(k));
  const stored: creation.StoredItem[] = [];
  for (let i = 0; i < g.count; i++) {
    const item = await picture(env, ctx, g, look, references, creation.ASPECT_SIZE[g.aspect], `ai:${g.id}:${i}`);
    if (item) stored.push(item);
  }
  await creation.finish(ctx, g.id, stored);
}

/** Polls after 20 s, 40 s, 80 s ... capped at 5 minutes; about 40 minutes in all before giving up */
const MAX_POLLS = 12;
const pollDelay = (attempt: number) => Math.min(300, 20 * 2 ** attempt);

/**
 * A composer video (domain/creation). Attempt 0 starts it from a scanned picture: the requester's own, or one
 * generated first (providers do not all return a thumbnail to scan, Seedance has none). Later attempts poll; the
 * finished video is copied to R2 at once (the provider's link lasts minutes), its thumbnail scanned when there is
 * one, stored as the requester's upload and transcoded, since posts and Stories play videos from HLS. Failure,
 * timeout or a blocked result refund the points (creation.finish with nothing).
 */
export async function video(env: Env, job: Extract<Job, { type: "creation.video" }>): Promise<void> {
  const ctx = jobCtx(env);
  if (job.attempt === 0) return startVideo(env, ctx, job.id);
  const g = await creation.polling(ctx, job.id);
  if (!g) return;
  const media = await mediaFor(env, ctx.config, g.character_id ?? undefined);
  const v = await media.video(g.provider_job!);
  if (v.status === "queued" || v.status === "in_progress") {
    if (job.attempt >= MAX_POLLS) return creation.finish(ctx, g.id, []);
    await ctx.jobs.dispatch({ ...job, attempt: job.attempt + 1 }, { delaySeconds: pollDelay(job.attempt - 1) });
    return;
  }
  if (v.status === "failed") return creation.finish(ctx, g.id, []);
  const [file, thumb] = await Promise.all([media.videoContent(g.provider_job!, "video"), media.videoContent(g.provider_job!, "thumbnail").then(fileBytes).catch(() => null)]);
  const bytes = await fileBytes(file);
  if (thumb && !(await imageAllowed(env, ctx, thumb, `ai:${g.id}:thumb`, g.account_id))) return creation.finish(ctx, g.id, []);
  const info = thumb ? await env.IMAGES.info(new Response(thumb).body!).catch(() => null) : null;
  const frame = !(info && "width" in info) && g.frame_key ? await one<{ width: number; height: number }>(env.DB_CONTENT, "SELECT width, height FROM media WHERE key = ?", g.frame_key) : null;
  const dims = info && "width" in info ? { width: info.width, height: info.height } : frame ? { width: frame.width, height: frame.height } : { width: 0, height: 0 };
  const durationMs = (g.seconds ?? (await videoOptions(ctx)).seconds) * 1000;
  const key = await storeMedia(env, ctx, g.account_id, bytes, "video", file.contentType || "video/mp4", { ...dims, durationMs });
  await ctx.jobs.dispatch({ type: "media.transcode", key, ownerId: g.account_id, target: "chat", refId: key });
  await creation.finish(ctx, g.id, [{ key, kind: "video", ...dims, durationMs }]);
}

const videoOptions = async (ctx: Ctx) => ({ seconds: 5, resolution: "720p", ...(await ctx.config.get<Partial<{ seconds: number; resolution: string }>>("creation.video", {})) });

async function startVideo(env: Env, ctx: Ctx, id: string): Promise<void> {
  const g = await creation.claim(ctx, id);
  if (!g) return;
  try {
    const look = await lookFor(env, g);
    const frameKey = g.source_key ?? (await picture(env, ctx, g, look, (look?.refImages ?? []).map((k) => ctx.media.publicUrl(k)), creation.ASPECT_SIZE[g.aspect], `ai:${g.id}:frame`, false))?.key;
    if (!frameKey) return creation.finish(ctx, g.id, []);
    const opts = await videoOptions(ctx);
    const media = await mediaFor(env, ctx.config, g.character_id ?? undefined);
    const scene = sceneOf(g);
    const v = await media.startVideo({ prompt: look ? lookPrompt(look, scene) : scene, seconds: g.seconds ?? opts.seconds, resolution: opts.resolution, firstFrame: ctx.media.publicUrl(frameKey), idempotencyKey: `ai:${g.id}` });
    await creation.videoStarted(ctx, g.id, v.id, frameKey);
    await ctx.jobs.dispatch({ type: "creation.video", id: g.id, attempt: 1 }, { delaySeconds: 30 });
  } catch (e) {
    ctx.log.warn("creation.video_failed", { id: g.id, err: String(e) });
    await creation.finish(ctx, g.id, []);
  }
}

/**
 * A new photo or short video for a fan's asset request (chat.startAssetGeneration): the Character's look as in its
 * initiated messages, within its daily picture or video cap, already paid by the fan (the owner pays nothing). A photo
 * joins the Character's library and is sent as the Character at once; a video is started here and delivered by the
 * character.video job. Not sent: the fan gets the points back (chat.settleAssetGeneration).
 */
export async function assetGenerate(env: Env, job: Extract<Job, { type: "chat.asset_generate" }>): Promise<void> {
  const ctx = jobCtx(env);
  const g = await chat.claimAssetGeneration(ctx, job.id);
  if (!g) return;
  let sent: { assetId: string } | null = null;
  try {
    const p = await persona(env, g.character_id);
    const blocked = await one(env.DB_CORE, "SELECT 1 AS x FROM blocks WHERE account_id = ? AND target_id = ? AND kind = 'block'", g.user_id, g.character_id);
    if (p && p.review_status === "approved" && !p.paused && !blocked) {
      const look = lookOf(g.character_id, p);
      if (g.kind === "video") {
        const scene = g.hint ? `A short selfie video sent in a chat because they asked for this: "${g.hint}"` : "A casual selfie video sent in a chat";
        const v = await renderVideo(env, ctx, look, scene, `ask:${g.id}`, (await characters.interactionLimits(ctx)).videosPerDay, true);
        if (v) {
          await chat.setAssetVideo(ctx, g.id, v.videoId);
          await ctx.jobs.dispatch(
            { type: "character.video", characterId: g.character_id, userId: g.user_id, conversationId: g.conversation_id, ...v, attempt: 0, generationId: g.id },
            { delaySeconds: 30 },
          );
          return;
        }
      } else {
        const scene = g.hint ? `A photo sent in a chat because they asked for this: "${g.hint}"` : "A casual selfie sent in a chat";
        const picture = await generateImage(env, ctx, look, scene, { idemKey: `ask:${g.id}`, fanPaid: true });
        if (picture) {
          const asset = await chat.addGeneratedAsset(ctx, g.character_id, picture, g.hint);
          const r = await env.CONVERSATION.getByName(g.conversation_id).postAsCharacter(
            g.character_id,
            "",
            [{ key: asset.key, kind: MediaKind.IMAGE, width: asset.width, height: asset.height, durationMs: 0, nsfw: !!p.nsfw, placeholder: "" }],
            { asset: true },
          );
          if (!("error" in r)) sent = { assetId: asset.id };
        }
      }
    }
  } catch (e) {
    ctx.log.warn("chat.asset_generate_failed", { id: g.id, err: String(e) });
  }
  await chat.settleAssetGeneration(ctx, g.id, sent);
}
