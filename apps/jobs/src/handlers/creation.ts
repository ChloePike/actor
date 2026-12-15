import { MediaKind } from "@app/contracts/realtime";
import type { Job } from "@app/core";
import { one } from "@app/db";
import * as characters from "@app/domain/characters";
import * as chat from "@app/domain/chat";
import * as creation from "@app/domain/creation";
import { mediaFor } from "../adapters/ai.ts";
import { fileBytes, generateImage, imageAllowed, lookPrompt, storeMedia } from "../adapters/generate.ts";
import { jobCtx } from "../ctx.ts";
import { lookOf, renderVideo } from "./character-content.ts";
import { persona } from "./character.ts";

/**
 * Pictures from the composer (domain/creation): each one generated, scanned like any upload and stored as the
 * requester's own image, in the look of the chosen Character when there is one. Pictures that fail or are blocked
 * are refunded by creation.finish.
 */
export async function image(env: Env, job: Extract<Job, { type: "creation.image" }>): Promise<void> {
  const ctx = jobCtx(env);
  const g = await creation.claim(ctx, job.id);
  if (!g) return;
  const p = g.character_id ? await persona(env, g.character_id) : null;
  const look = g.character_id && p ? lookOf(g.character_id, p) : null;
  const references = look?.refImages.map((k) => ctx.media.publicUrl(k)) ?? [];
  const scene = `${g.nsfw ? "" : "Keep it safe for work. "}${g.prompt}`;
  const prompt = look ? lookPrompt(look, scene) : scene;
  const stored: creation.StoredImage[] = [];
  const media = await mediaFor(env, ctx.config, g.character_id ?? undefined);
  for (let i = 0; i < g.count; i++) {
    try {
      const file = await media.image({ purpose: references.length ? "image_ref" : "image", prompt, references, size: creation.ASPECT_SIZE[g.aspect], idempotencyKey: `ai:${g.id}:${i}` });
      const bytes = await fileBytes(file);
      if (!(await imageAllowed(env, ctx, bytes, `ai:${g.id}:${i}`, g.account_id))) continue;
      const info = await env.IMAGES.info(new Response(bytes).body!).catch(() => null);
      const size = info && "width" in info ? { width: info.width, height: info.height } : { width: 0, height: 0 };
      stored.push({ key: await storeMedia(env, ctx, g.account_id, bytes, "image", file.contentType, size), ...size });
    } catch (e) {
      ctx.log.warn("creation.image_failed", { id: g.id, i, err: String(e) });
    }
  }
  await creation.finish(ctx, g.id, stored);
}

/**
 * A new photo or short video for a fan's asset request (chat.startAssetGeneration): the Character's look as in its
 * initiated messages, paid by its owner (within the daily picture or video cap and the balance; a photo is charged
 * after the scan). A photo joins the Character's library and is sent as the Character at once; a video is started
 * here and delivered by the character.video job. The fan pays only once it is sent.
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
        const v = await renderVideo(env, ctx, look, scene, `ask:${g.id}`, (await characters.interactionLimits(ctx)).videosPerDay);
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
        const picture = await generateImage(env, ctx, look, scene, { idemKey: `ask:${g.id}` });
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
