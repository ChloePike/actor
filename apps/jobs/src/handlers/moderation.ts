import type { Job } from "@app/core";
import { applyCommentScan } from "@app/domain/drama";
import { applyScan } from "@app/domain/posts";
import { answerText, applyAnswerScan } from "@app/domain/stories";
import { one } from "@app/db";
import { blockingLabels, episodeScanSource, logBlock, markEpisodeClean, markMediaClean, scanSource, takeDownEpisode, takeDownMedia } from "@app/domain/moderation";
import { imageModerator, modelFor, moderator } from "../adapters/ai.ts";
import { jobCtx } from "../ctx.ts";

/** Longest side of the copy sent to the image classifier; keeps the base64 payload small */
const SCAN_SIZE = 768;

/**
 * AI review. NSFW is allowed (publishers flag it themselves), so content is blocked only when a label crosses its
 * threshold in admin config (moderation.thresholds). User-created Characters must pass before going live.
 */
export async function scan(env: Env, job: Extract<Job, { type: "moderation.scan" }>): Promise<void> {
  const ctx = jobCtx(env);
  const model = await modelFor(env, ctx.config);
  if (job.subject === "media" || job.subject === "episode") {
    // Episode posters sit in the private episodes bucket next to the HLS output.
    const episode = job.subject === "episode";
    const src = episode ? await episodeScanSource(ctx, job.id) : await scanSource(ctx, job.id);
    if (!src) return;
    const obj = await (episode ? env.EPISODES : env.MEDIA).get(src.imageKey);
    if (!obj) return;
    // The Images binding decodes and resizes outside this Worker and returns base64, so no pixels are handled here.
    const small = await env.IMAGES.input(obj.body)
      .transform({ width: SCAN_SIZE, height: SCAN_SIZE, fit: "scale-down" })
      .output({ format: "image/jpeg", quality: 80, anim: false });
    const dataUrl = `data:image/jpeg;base64,${await new Response(small.image({ encoding: "base64" })).text()}`;
    const mod = imageModerator(model);
    const blocked = await blockingLabels(ctx, await mod.check({ kind: "image", content: dataUrl }));
    if (episode) await (blocked.length ? takeDownEpisode(ctx, job.id, blocked) : markEpisodeClean(ctx, job.id));
    else if (blocked.length) {
      const { message } = await takeDownMedia(ctx, job.id, blocked);
      if (message) await env.CONVERSATION.getByName(message.conversationId).removeMedia(message.messageId, job.id);
    } else await markMediaClean(ctx, job.id);
    return;
  }
  const mod = moderator(model);
  if (job.subject === "character") {
    const c = await one<{ persona: string; greeting: string; owner_id: string | null }>(
      env.DB_CORE,
      "SELECT c.persona, c.greeting, a.owner_id FROM characters c JOIN accounts a ON a.id = c.account_id WHERE c.account_id = ?",
      job.id,
    );
    if (!c) return;
    const blocked = await blockingLabels(ctx, await mod.check({ kind: "text", content: `${c.persona}\n\n${c.greeting}` }));
    await env.DB_CORE.prepare("UPDATE characters SET review_status = ?, review_note = ?, updated_at = ? WHERE account_id = ?")
      .bind(blocked.length ? "rejected" : "approved", blocked.join(",") || null, Date.now(), job.id)
      .run();
    if (blocked.length) await logBlock(ctx, "character", job.id, c.owner_id, blocked);
    return;
  }
  if (job.subject === "post") {
    // Published posts are checked after the fact; generated drafts in the AI gate wait for this verdict to go live.
    const p = await one<{ text: string }>(env.DB_CONTENT, "SELECT text FROM posts WHERE id = ? AND (status = 'published' OR ai_status = 'pending')", job.id);
    if (!p) return;
    const blocked = p.text ? await blockingLabels(ctx, await mod.check({ kind: "text", content: p.text })) : [];
    await applyScan(ctx, job.id, blocked);
    return;
  }
  if (job.subject === "comment") {
    const c = await one<{ text: string }>(env.DB_CONTENT, "SELECT text FROM episode_comments WHERE id = ? AND removed_at IS NULL", job.id);
    if (!c) return;
    await applyCommentScan(ctx, job.id, await blockingLabels(ctx, await mod.check({ kind: "text", content: c.text })));
    return;
  }
  if (job.subject === "answer") {
    const a = await answerText(ctx, job.id);
    if (!a) return;
    const blocked = await blockingLabels(ctx, await mod.check({ kind: "text", content: a.text }));
    if (await applyAnswerScan(ctx, job.id, blocked)) await logBlock(ctx, "answer", job.id, a.responderId, blocked);
    return;
  }
  // Message scanning plugs in here.
}
