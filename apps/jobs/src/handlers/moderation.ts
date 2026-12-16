import type { Job } from "@app/core";
import { applyCommentScan } from "@app/domain/drama";
import { applyScan } from "@app/domain/posts";
import { answerText, applyAnswerScan } from "@app/domain/stories";
import { one } from "@app/db";
import {
  blockingLabels, checkSource, doneImageScans, episodeScanSource, imageScanConfig, imageScanSource, imageSpamLabels, logBlock, markEpisodeClean, markMediaClean, queuedImageScans, retryImageScan, saveCheck,
  scanSource, spamLabels, takeDownEpisode, takeDownMedia, textLabels, type QueuedScan,
} from "@app/domain/moderation";
import { imageModerator, imageReader, modelFor, moderator } from "../adapters/ai.ts";
import { jobCtx } from "../ctx.ts";

/** Longest side of the copy sent to the image classifier; keeps the base64 payload small */
const SCAN_SIZE = 768;

/** The picture as the classifiers take it: a downscaled JPEG data URL. The Images binding resizes outside this Worker, so no pixels are handled here. */
async function dataUrl(env: Env, bucket: "media" | "episodes", key: string): Promise<string | null> {
  const obj = await (bucket === "episodes" ? env.EPISODES : env.MEDIA).get(key);
  if (!obj) return null;
  const small = await env.IMAGES.input(obj.body)
    .transform({ width: SCAN_SIZE, height: SCAN_SIZE, fit: "scale-down" })
    .output({ format: "image/jpeg", quality: 80, anim: false });
  return `data:image/jpeg;base64,${await new Response(small.image({ encoding: "base64" })).text()}`;
}

/**
 * AI review; texts also get the rule-based spam and ad check (antispam.text). NSFW is allowed (publishers flag it
 * themselves), so content is blocked only when a label crosses its threshold in admin config
 * (moderation.thresholds). User-created Characters must pass before going live.
 */
export async function scan(env: Env, job: Extract<Job, { type: "moderation.scan" }>): Promise<void> {
  const ctx = jobCtx(env);
  const model = await modelFor(env, ctx.config);
  if (job.subject === "media" || job.subject === "episode") {
    // Episode posters sit in the private episodes bucket next to the HLS output.
    const episode = job.subject === "episode";
    const src = episode ? await episodeScanSource(ctx, job.id) : await scanSource(ctx, job.id);
    if (!src) return;
    const url = await dataUrl(env, episode ? "episodes" : "media", src.imageKey);
    if (!url) return;
    const mod = imageModerator(model);
    const blocked = await blockingLabels(ctx, await mod.check({ kind: "image", content: url }));
    if (episode) await (blocked.length ? takeDownEpisode(ctx, job.id, blocked) : markEpisodeClean(ctx, job.id));
    else if (blocked.length) {
      const { message } = await takeDownMedia(ctx, job.id, blocked);
      if (message) await env.CONVERSATION.getByName(message.conversationId).removeMedia(message.messageId, job.id);
    } else await markMediaClean(ctx, job.id);
    return;
  }
  // A person's text that was not sampled gets the rule-based spam check alone
  const mod = job.ai === false ? null : moderator(model);
  if (job.subject === "character") {
    if (!mod) return;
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
    const blocked = p.text ? await textLabels(ctx, mod, p.text) : [];
    await applyScan(ctx, job.id, blocked);
    return;
  }
  if (job.subject === "comment") {
    const c = await one<{ text: string }>(env.DB_CONTENT, "SELECT text FROM episode_comments WHERE id = ? AND removed_at IS NULL", job.id);
    if (!c) return;
    await applyCommentScan(ctx, job.id, await textLabels(ctx, mod, c.text));
    return;
  }
  if (job.subject === "answer") {
    const a = await answerText(ctx, job.id);
    if (!a) return;
    const blocked = await textLabels(ctx, mod, a.text);
    if (await applyAnswerScan(ctx, job.id, blocked)) await logBlock(ctx, "answer", job.id, a.responderId, blocked);
    return;
  }
  // Message scanning plugs in here.
}

type ReportCheckJob = Extract<Job, { type: "moderation.report_check" }>;

/**
 * The AI check a first report asks for. The verdict is filed beside the report (report_checks) and the queue flags
 * it; nothing is hidden or taken down here, whatever it finds. The text goes through the same text check and spam
 * rules as a sampled item, the pictures through the image check.
 */
export async function reportCheck(env: Env, job: ReportCheckJob): Promise<void> {
  const ctx = jobCtx(env);
  const src = await checkSource(ctx, job.subject, job.id);
  if (!src) return;
  const model = await modelFor(env, ctx.config);
  const verdicts = [];
  if (src.text.trim()) verdicts.push(await moderator(model).check({ kind: "text", content: src.text }));
  const image = imageModerator(model);
  for (const i of src.images) {
    const url = await dataUrl(env, i.bucket, i.key);
    if (url) verdicts.push(await image.check({ kind: "image", content: url }));
  }
  const scores: Record<string, number> = {};
  for (const v of verdicts) for (const l of v.labels) scores[l] = Math.max(scores[l] ?? 0, v.scores?.[l] ?? 1);
  const labels = Object.keys(scores);
  const spam = await spamLabels(ctx, src.text);
  const likely = (await Promise.all(verdicts.map((v) => blockingLabels(ctx, v)))).some((b) => b.length) || spam.length > 0;
  for (const l of spam) if (!(l in scores)) scores[l] = 1;
  await saveCheck(ctx, job.subject, job.id, { labels: [...new Set([...labels, ...spam])], scores, likely });
}

/** Queued pictures read per minute run: this many model calls at most, so a backlog drains over a few runs */
const MAX_CALLS_PER_RUN = 10;

/**
 * Image spam scan, run by the minute cron: reads the oldest queued uploads in batches of `antispam.image_scan.batch`
 * pictures per model call. A picture the answer leaves out or garbles goes back (alone) for another try; the rest of
 * the batch is done. A spam hit is taken down like any block (appealable, counts toward antispam.auto_restrict_after).
 * Worst case from upload to verdict: one minute for the next run plus the backlog (MAX_CALLS_PER_RUN calls per run).
 */
export async function drainImageScans(env: Env): Promise<void> {
  const ctx = jobCtx(env);
  const cfg = await imageScanConfig(ctx);
  if (!cfg.enabled) return;
  const size = Math.max(1, Math.floor(cfg.batch));
  const queued = await queuedImageScans(ctx, size * MAX_CALLS_PER_RUN);
  if (!queued.length) return;
  const exempt = new Set(cfg.exempt);
  const ready: Array<{ q: QueuedScan; imageKey: string; url: string }> = [];
  const done: string[] = [];
  for (const q of queued) {
    const src = exempt.has(q.ownerId) ? null : await imageScanSource(ctx, q.key);
    if (!src) done.push(q.key);
    else if (src.wait) await retryImageScan(ctx, q.key);
    else {
      const url = await dataUrl(env, "media", src.imageKey);
      if (url) ready.push({ q, imageKey: src.imageKey, url });
      else await retryImageScan(ctx, q.key);
    }
  }
  const reader = imageReader(await modelFor(env, ctx.config));
  for (let i = 0; i < ready.length; i += size) {
    const group = ready.slice(i, i + size);
    let reads;
    try {
      reads = await reader.read(group.map((g) => g.url));
    } catch {
      for (const g of group) await retryImageScan(ctx, g.q.key);
      continue;
    }
    for (const [n, g] of group.entries()) {
      const read = reads[n];
      if (!read) {
        await retryImageScan(ctx, g.q.key);
        continue;
      }
      done.push(g.q.key);
      const labels = await imageSpamLabels(ctx, read);
      if (!labels.length) continue;
      const { message } = await takeDownMedia(ctx, g.q.key, labels);
      if (message) await env.CONVERSATION.getByName(message.conversationId).removeMedia(message.messageId, g.q.key);
    }
  }
  await doneImageScans(ctx, done);
}
