import { MediaKind } from "@app/contracts/realtime";
import { AppError, type Job } from "@app/core";
import { one } from "@app/db";
import * as characters from "@app/domain/characters";
import * as chat from "@app/domain/chat";
import * as commerce from "@app/domain/commerce";
import * as posts from "@app/domain/posts";
import * as stories from "@app/domain/stories";
import { config, fillLines, localDay, localHour, parseReply, readOwnTexts, splitBubbles } from "@app/harness";
import { harnessConfig, mediaFor, modelFor } from "../adapters/ai.ts";
import { charge, fileBytes, generateImage, generationPoints, hasLook, imageAllowed, lookPrompt, storeMedia, type Look } from "../adapters/generate.ts";
import { jobCtx } from "../ctx.ts";
import { inHours, person, persona, profile, takenOver, toChatLine, zoneOf, type Persona } from "./character.ts";
import { notesAbout, opening, plainPost } from "./character-social.ts";

export const lookOf = (characterId: string, p: Persona): Look => ({
  characterId,
  ownerId: p.owner_id,
  timeZone: p.time_zone,
  refImages: JSON.parse(p.ref_images) as string[],
  styleLock: p.style_lock,
  appearance: p.appearance,
});

/** The 10-minute slot a scheduled run belongs to, so a redelivered job reuses the same generation request */
const slotOf = (now: number) => Math.floor(now / 600_000);

/**
 * Scheduled auto-post or auto Story. A post may come with a picture of the Character (by chance, if it has a look and
 * the owner has the points); a Story is always a picture, so without one there is no Story.
 */
export async function autopost(env: Env, job: Extract<Job, { type: "character.autopost" }>): Promise<void> {
  const p = await persona(env, job.characterId);
  if (!p || p.review_status !== "approved" || p.paused || p.production_paused_at) return;
  const ctx = jobCtx(env);
  const model = await modelFor(env, ctx.config, job.characterId);
  const look = lookOf(job.characterId, p);
  const now = new Date();
  const localTime = `${localDay(now, p.time_zone)} ${String(localHour(now, p.time_zone)).padStart(2, "0")}h`;
  const idem = `${job.kind}:${job.characterId}:${slotOf(ctx.now)}`;

  if (job.kind === "story") {
    if (!hasLook(look)) return;
    const out = await model.complete({
      purpose: "post",
      maxTokens: 100,
      temperature: config.harness.replyTemperature,
      messages: [
        { role: "system", content: `${opening(profile(job.characterId, p))}\n\nDescribe in one sentence the photo of yourself you would put in your Story right now: where you are and what you are doing. No text in the picture.` },
        { role: "user", content: `Your local time: ${localTime}` },
      ],
    });
    const scene = plainPost(out.text);
    if (!scene) return;
    const media = await generateImage(env, ctx, look, `Vertical phone photo. ${scene}`, { idemKey: idem, size: "1080x1920" });
    if (!media) return;
    await stories.create(ctx, job.characterId, { authorId: job.characterId, media, nsfw: !!p.nsfw }).catch((e) => {
      if (!(e instanceof AppError)) throw e;
    });
    return;
  }

  const out = await model.complete({
    purpose: "post",
    maxTokens: 160,
    temperature: config.harness.replyTemperature,
    messages: [
      { role: "system", content: `${opening(profile(job.characterId, p))}\n\nWrite one new post for your followers about what you're up to. Plain text only.` },
      { role: "user", content: `Your local time: ${localTime}` },
    ],
  });
  const text = plainPost(out.text).slice(0, 1000);
  if (!text) return;
  const chance = await ctx.config.get<number>("character.post_image_chance", 0.25);
  const picture = hasLook(look) && Math.random() < chance ? await generateImage(env, ctx, look, `A photo that goes with this post of yours: "${text}"`, { idemKey: idem }) : null;
  // Publishes directly or lands in the content queue, depending on the Character's publish settings.
  await characters.publishGenerated(ctx, job.characterId, text, { ...(picture ? { media: [picture] } : {}), notifyOwner: true });
}

/**
 * A new picture for a queued post, asked for in the studio queue editor (characters.repicture): made from the post's
 * text in the Character's look, scanned and charged to the owner like an auto-post picture (so it counts as a post
 * picture in the generation cost split). Nothing made (balance, daily cap, block) marks the run failed.
 */
export async function repicture(env: Env, job: Extract<Job, { type: "character.repicture" }>): Promise<void> {
  const ctx = jobCtx(env);
  const [p, target] = await Promise.all([persona(env, job.characterId), posts.repictureTarget(ctx, job.postId)]);
  if (!target) return;
  const look = p ? lookOf(job.characterId, p) : null;
  // A provider error ends the run too: the editor shows it failed and the owner can ask again.
  const picture =
    look && hasLook(look)
      ? await generateImage(env, ctx, look, `A photo that goes with this post of yours: "${target.text}"`, { idemKey: `post:repicture:${job.postId}:${job.nonce}` }).catch((e) => {
          ctx.log.warn("character.repicture_failed", { postId: job.postId, err: String(e) });
          return null;
        })
      : null;
  await posts.setGeneratedPicture(ctx, job.postId, picture);
}

/**
 * Messages the Character starts (spec: Character-initiated messages): to people who chatted with it lately and let
 * Characters text first, at their chosen frequency, never in their quiet hours, never twice in a row unanswered, and
 * never while the owner writes as the Character. Sometimes with a picture or a short video of it.
 */
export async function initiate(env: Env, job: Extract<Job, { type: "character.initiate" }>): Promise<void> {
  const p = await persona(env, job.characterId);
  if (!p || p.review_status !== "approved" || p.paused || p.production_paused_at || !p.initiate) return;
  const ctx = jobCtx(env);
  if ((await ctx.config.get<{ textFirst?: boolean }>("features", {})).textFirst === false) return;
  await harnessConfig(ctx.config);
  const [targets, settings, limits] = await Promise.all([characters.initiateTargets(ctx, job.characterId), characters.initiateSettings(ctx), characters.interactionLimits(ctx)]);
  if (!targets.length) return;
  const model = await modelFor(env, ctx.config, job.characterId);
  const look = lookOf(job.characterId, p);
  const character = profile(job.characterId, p);
  const now = new Date();
  for (const t of targets) {
    const tz = await zoneOf(ctx, { time_zone: t.timeZone });
    if (inHours(localHour(now, tz), config.quietHours)) continue;
    const convo = env.CONVERSATION.getByName(t.conversationId);
    const all = await convo.chatLines(config.harness.recentMessages);
    if (!all.length || all.at(-1)!.senderId === job.characterId || takenOver(all, job.characterId, now)) continue;
    const viewer = await person(env, t.userId);
    if (!viewer?.text_first) continue;
    if (!(await characters.mayAct(ctx, job.characterId, "dm", limits.dmsPerDay, p.time_zone))) return;
    if (!(await characters.claimInitiate(ctx, job.characterId, t))) continue;

    const recent = all.map((l) => toChatLine(l, job.characterId, p.display_name));
    const memory = await notesAbout(env, t.userId, job.characterId, localDay(now, tz));
    const out = await model.complete({
      purpose: "reply",
      temperature: config.harness.replyTemperature,
      maxTokens: config.harness.maxReplyTokens,
      messages: [
        {
          role: "system",
          content: [
            opening(character),
            memory,
            "You are texting them first; they have not written since the chat below. Send one or two short texts: something from your day, or something you remember about them. Do not ask why they went quiet and do not guilt them.",
          ].filter(Boolean).join("\n\n"),
        },
        { role: "user", content: `Your chat so far:\n${recent.map((l) => `${l.isUser ? "Them" : "You"}: ${l.body}`).join("\n")}\n\nTheir local time: ${String(localHour(now, tz)).padStart(2, "0")}h` },
      ],
    });
    const user = { callMe: viewer.display_name || viewer.username || "", timezone: tz, birthdate: viewer.birthday };
    const texts = fillLines({ user }, splitBubbles(parseReply(out.text).text).slice(0, 2));
    // Unasked texts never pressure them; an unread one never goes.
    const read = await readOwnTexts(model, texts, { chat: recent });
    const sendable = read ? texts.filter((x) => !read.pressure.has(x)) : [];
    if (!sendable.length) continue;

    const roll = hasLook(look) ? Math.random() : 1;
    const scene = `A casual selfie sent in a chat, matching this text: "${sendable.join(" ")}"`;
    const idem = `dm:${job.characterId}:${t.userId}:${slotOf(ctx.now)}`;
    const picture = roll >= settings.videoChance && roll < settings.videoChance + settings.imageChance ? await generateImage(env, ctx, look, scene, { idemKey: idem }) : null;
    for (const [i, text] of sendable.entries()) {
      const media = picture && i === sendable.length - 1 ? [{ key: picture.key, kind: MediaKind.IMAGE, width: picture.width, height: picture.height, durationMs: 0, nsfw: !!p.nsfw, placeholder: "" }] : [];
      await convo.postAsCharacter(job.characterId, text, media);
    }
    if (roll < settings.videoChance) await startVideo(env, ctx, look, t, scene, idem, limits.videosPerDay);
  }
}

type Ctx = ReturnType<typeof jobCtx>;

/** Pays for and starts a short video of the Character; the character.video job delivers it when it is ready. */
async function startVideo(env: Env, ctx: Ctx, look: Look, t: { userId: string; conversationId: string }, scene: string, idem: string, cap: number): Promise<void> {
  const v = await renderVideo(env, ctx, look, scene, idem, cap);
  if (v) await ctx.jobs.dispatch({ type: "character.video", characterId: look.characterId, userId: t.userId, conversationId: t.conversationId, ...v, attempt: 0 }, { delaySeconds: 30 });
}

/**
 * Starts a short video of the Character at the provider, paid by its owner: only within the daily video cap and with
 * the points (`character.generation_points.video`). `fanPaid`: a fan's asset request paid for it (frame included),
 * the owner is not charged and `points` is 0. Null when it cannot be made; the caller polls with character.video.
 */
export async function renderVideo(env: Env, ctx: Ctx, look: Look, scene: string, idem: string, cap: number, fanPaid = false): Promise<{ videoId: string; points: number; frameKey: string } | null> {
  const points = fanPaid ? 0 : (await generationPoints(ctx)).video;
  if ((await commerce.balance(ctx, look.ownerId)).balance < points) return null;
  if (!(await characters.mayAct(ctx, look.characterId, "video", cap, look.timeZone))) return null;
  // Providers do not all return a thumbnail to scan, so the video starts from a picture that already passed the scan:
  // the first reference picture (scanned on upload) or a generated one.
  const frameKey = look.refImages[0] ?? (await generateImage(env, ctx, look, scene, { idemKey: `frame:${idem}`, size: "720x1280", fanPaid }))?.key;
  if (!frameKey) return null;
  const key = `video:${idem}`;
  if (!(await charge(ctx, look, points, key))) return null;
  const opts = { seconds: 5, resolution: "720p", ...(await ctx.config.get<Partial<{ seconds: number; resolution: string }>>("character.video", {})) };
  try {
    const media = await mediaFor(env, ctx.config, look.characterId);
    const v = await media.startVideo({
      prompt: lookPrompt(look, scene.replace("selfie", "selfie video")),
      seconds: opts.seconds,
      resolution: opts.resolution,
      firstFrame: ctx.media.publicUrl(frameKey),
      idempotencyKey: key,
    });
    return { videoId: v.id, points, frameKey };
  } catch (e) {
    await refund(ctx, look.ownerId, look.characterId, points, key);
    throw e;
  }
}

const refund = (ctx: Ctx, ownerId: string, characterId: string, points: number, key: string) =>
  points > 0 ? commerce.credit(ctx, ownerId, points, "refund", { type: "character", id: characterId }, `refund:${key}`) : Promise.resolve();

/** Polls after 20 s, 40 s, 80 s ... capped at 5 minutes; about 40 minutes in all before giving up */
const MAX_POLLS = 12;
const pollDelay = (attempt: number) => Math.min(300, 20 * 2 ** attempt);

/**
 * A video for an initiated message or a fan's asset request: polled until the provider is done, copied to R2 at once
 * (its link lasts minutes), its thumbnail scanned like any image (or, without one, its scanned first frame stands in),
 * then sent in the chat; an asked-for video joins the Character's library and its price goes to the Character then.
 * Failure, timeout or a blocked result refund who paid: the owner's points, or the fan's for an asset request.
 */
export async function video(env: Env, job: Extract<Job, { type: "character.video" }>): Promise<void> {
  const ctx = jobCtx(env);
  const p = await persona(env, job.characterId);
  const owner = p?.owner_id ?? (await one<{ owner_id: string }>(env.DB_CORE, "SELECT owner_id FROM accounts WHERE id = ?", job.characterId))?.owner_id;
  const giveUp = async () => {
    if (owner) await refund(ctx, owner, job.characterId, job.points, `video:${job.videoId}`);
    if (job.generationId) await chat.settleAssetGeneration(ctx, job.generationId, null);
  };
  const media = await mediaFor(env, ctx.config, job.characterId);
  const v = await media.video(job.videoId);
  if (v.status === "queued" || v.status === "in_progress") {
    if (job.attempt + 1 >= MAX_POLLS) return giveUp();
    await ctx.jobs.dispatch({ ...job, attempt: job.attempt + 1 }, { delaySeconds: pollDelay(job.attempt) });
    return;
  }
  if (v.status === "failed" || !p || p.review_status !== "approved" || p.paused) return giveUp();
  if (await one(env.DB_CORE, "SELECT 1 AS x FROM blocks WHERE account_id = ? AND target_id = ? AND kind = 'block'", job.userId, job.characterId)) return giveUp();
  // A missing thumbnail (Seedance has none) is fine when the video started from a scanned frame.
  const [file, thumb] = await Promise.all([
    media.videoContent(job.videoId, "video"),
    media.videoContent(job.videoId, "thumbnail").then(fileBytes).catch(() => null),
  ]);
  const bytes = await fileBytes(file);
  if (thumb ? !(await imageAllowed(env, ctx, thumb, `video:${job.videoId}`, p.owner_id)) : !job.frameKey) return giveUp();
  const info = thumb ? await env.IMAGES.info(new Response(thumb).body!).catch(() => null) : null;
  const frame = !info && job.frameKey ? await one<{ width: number; height: number }>(env.DB_CONTENT, "SELECT width, height FROM media WHERE key = ?", job.frameKey) : null;
  const size = info && "width" in info ? { width: info.width, height: info.height } : frame ? { width: frame.width, height: frame.height } : { width: 0, height: 0 };
  const seconds = (await ctx.config.get<Partial<{ seconds: number }>>("character.video", {})).seconds ?? 5;
  const durationMs = seconds * 1000;
  const key = await storeMedia(env, ctx, job.characterId, bytes, "video", file.contentType || "video/mp4", { ...size, durationMs });
  const convo = env.CONVERSATION.getByName(job.conversationId);
  if (!job.generationId) {
    await convo.postAsCharacter(job.characterId, "", [{ key, kind: MediaKind.VIDEO, ...size, durationMs, nsfw: !!p.nsfw, placeholder: "" }]);
    return;
  }
  const g = await one<{ hint: string }>(env.DB_CORE, "SELECT hint FROM chat_asset_generations WHERE id = ?", job.generationId);
  const asset = await chat.addGeneratedAsset(ctx, job.characterId, { key, kind: "video", ...size, durationMs }, g?.hint ?? "");
  const r = await convo.postAsCharacter(job.characterId, "", [{ key, kind: MediaKind.VIDEO, ...size, durationMs, nsfw: !!p.nsfw, placeholder: "" }], { asset: true });
  // The owner paid for a video that is now in the library; only the fan's charge depends on the send.
  await chat.settleAssetGeneration(ctx, job.generationId, "error" in r ? null : { assetId: asset.id });
}
