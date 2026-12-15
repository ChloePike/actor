import { newId, type Job } from "@app/core";
import { SYSTEM_REPORTER } from "@app/domain/moderation";
import { one } from "@app/db";
import { blockingLabels, episodeScanSource, logBlock, markEpisodeClean, markMediaClean, scanSource, takeDownEpisode, takeDownMedia } from "@app/domain/moderation";
import { workersAiImageModerator, workersAiModerator } from "../adapters/ai.ts";
import { jobCtx } from "../ctx.ts";

/** Longest side of the copy sent to the image classifier; keeps the base64 payload small */
const SCAN_SIZE = 768;

/**
 * AI review. NSFW is allowed (publishers flag it themselves), so content is blocked only when a label crosses its
 * threshold in admin config (moderation.thresholds). User-created Characters must pass before going live.
 */
export async function scan(env: Env, job: Extract<Job, { type: "moderation.scan" }>): Promise<void> {
  const ctx = jobCtx(env);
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
    const mod = workersAiImageModerator(env, await ctx.config.get("ai.image_moderation_model", "@cf/meta/llama-4-scout-17b-16e-instruct"));
    const blocked = await blockingLabels(ctx, await mod.check({ kind: "image", content: dataUrl }));
    if (episode) await (blocked.length ? takeDownEpisode(ctx, job.id, blocked) : markEpisodeClean(ctx, job.id));
    else await (blocked.length ? takeDownMedia(ctx, job.id, blocked) : markMediaClean(ctx, job.id));
    return;
  }
  const mod = workersAiModerator(env, await ctx.config.get("ai.moderation_model", "@cf/meta/llama-guard-3-8b"));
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
    const p = await one<{ text: string; author_id: string }>(env.DB_CONTENT, "SELECT text, author_id FROM posts WHERE id = ?", job.id);
    if (!p?.text) return;
    const blocked = await blockingLabels(ctx, await mod.check({ kind: "text", content: p.text }));
    if (!blocked.length) return;
    // The block is also filed as a report so staff can review it in the moderation queue and restore false positives.
    const now = Date.now();
    await env.DB_CONTENT.batch([
      env.DB_CONTENT.prepare("UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ?").bind(now, job.id),
      env.DB_CONTENT.prepare("INSERT INTO reports (id, reporter_id, subject, subject_id, reason, created_at) VALUES (?, ?, 'post', ?, ?, ?)").bind(newId(now), SYSTEM_REPORTER, job.id, `ai: ${blocked.join(", ")}`.slice(0, 500), now),
    ]);
    await logBlock(ctx, "post", job.id, p.author_id, blocked);
  }
  // Message scanning plugs in here.
}
