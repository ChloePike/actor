import { newId, type Job } from "@app/core";
import { SYSTEM_REPORTER } from "@app/domain/moderation";
import { one } from "@app/db";
import { workersAiModerator } from "../adapters/ai.ts";
import { jobCtx } from "../ctx.ts";

/**
 * AI review. NSFW is allowed (publishers flag it themselves), so this only blocks what the
 * moderation model marks unsafe. User-created Characters must pass before going live.
 */
export async function scan(env: Env, job: Extract<Job, { type: "moderation.scan" }>): Promise<void> {
  const ctx = jobCtx(env);
  const mod = workersAiModerator(env, await ctx.config.get("ai.moderation_model", "@cf/meta/llama-guard-3-8b"));
  if (job.subject === "character") {
    const c = await one<{ persona: string; greeting: string }>(env.DB_CORE, "SELECT persona, greeting FROM characters WHERE account_id = ?", job.id);
    if (!c) return;
    const r = await mod.check({ kind: "text", content: `${c.persona}\n\n${c.greeting}` });
    await env.DB_CORE.prepare("UPDATE characters SET review_status = ?, review_note = ?, updated_at = ? WHERE account_id = ?")
      .bind(r.allowed ? "approved" : "rejected", r.labels.join(",") || null, Date.now(), job.id)
      .run();
    return;
  }
  if (job.subject === "post") {
    const p = await one<{ text: string }>(env.DB_CONTENT, "SELECT text FROM posts WHERE id = ?", job.id);
    if (!p?.text) return;
    const r = await mod.check({ kind: "text", content: p.text });
    if (!r.allowed) {
      // The block is filed as a report so staff can review it in the moderation queue and restore false positives.
      const now = Date.now();
      await env.DB_CONTENT.batch([
        env.DB_CONTENT.prepare("UPDATE posts SET status = 'removed', updated_at = ? WHERE id = ?").bind(now, job.id),
        env.DB_CONTENT.prepare("INSERT INTO reports (id, reporter_id, subject, subject_id, reason, created_at) VALUES (?, ?, 'post', ?, ?, ?)").bind(newId(now), SYSTEM_REPORTER, job.id, `ai: ${r.labels.join(", ")}`.slice(0, 500), now),
      ]);
    }
  }
  // Media and message scanning plug in here once an image classifier is chosen.
}
