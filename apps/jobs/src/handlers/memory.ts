import type { Job } from "@app/core";
import { one } from "@app/db";
import { config } from "@app/harness";
import { harnessConfig, modelFor, vectorStore } from "../adapters/ai.ts";
import { backfillConversations, runMemoryJob, runNight, syncNoteVectors, takeDueNights } from "../adapters/memory.ts";
import { dispatchFirstText } from "./character.ts";
import { jobCtx } from "../ctx.ts";

/** Learns from one exchange, after the reply has gone out (dispatched by character.reply). */
export async function extract(env: Env, job: Extract<Job, { type: "memory.extract" }>): Promise<void> {
  const ctx = jobCtx(env);
  const model = await modelFor(env, ctx.config, job.characterId);
  const lines = await env.CONVERSATION.getByName(job.conversationId).chatLines(config.harness.recentMessages);
  const ids = new Set(job.messageIds);
  // A message unsent while the job waited is gone from the chat, and nothing is learned from it.
  const theirs = lines.filter((l) => ids.has(l.id));
  if (!theirs.length) return;
  const first = lines.indexOf(theirs[0]!);
  // In a group, lines from other members are not about the person this memory is for.
  const said = (l: (typeof lines)[number]) => `${l.senderId === job.characterId ? "Character" : l.senderId === job.userId ? "Them" : "Someone else"}: ${l.text}`;
  const context = lines.slice(Math.max(0, first - config.memory.contextMessages), first).map(said);
  await runMemoryJob(
    env.DB_CORE,
    model,
    vectorStore(env),
    job,
    { userLines: theirs.map((l) => l.text), contextLines: context, asksLanguage: theirs.flatMap((l) => (l.asksLanguage ? [l.asksLanguage] : [])), chat: lines.map(said) },
    await ctx.config.get("ai.default_timezone", "UTC"),
  );
}

/** Catch-up for vector writes a memory job could not finish. */
export async function syncVectors(env: Env): Promise<void> {
  const store = vectorStore(env);
  if (!store) return;
  await syncNoteVectors(env.DB_CORE, await modelFor(env, jobCtx(env).config), store);
}

/**
 * From the 10-minute cron: queues a scan when a night is due (`relationships.night_due`, the person's local
 * `memory.nightHour`). One indexed row read when none is; the scan and each night are queue jobs.
 */
export async function queueNight(env: Env): Promise<void> {
  const due = await one(env.DB_CORE, "SELECT 1 AS x FROM relationships WHERE night_due <= ? LIMIT 1", Date.now());
  if (due) await jobCtx(env).jobs.dispatch({ type: "memory.night_scan" });
}

/** A page of relationships due a night, one job each, and another scan while pages come back full. */
export async function nightScan(env: Env): Promise<void> {
  const ctx = jobCtx(env);
  await harnessConfig(ctx.config);
  const rows = await takeDueNights(env.DB_CORE, Date.now(), config.memory.nightPage);
  await ctx.jobs.dispatchMany([
    ...rows.map((r) => ({ type: "memory.night" as const, userId: r.user_id, characterId: r.character_id })),
    ...(rows.length === config.memory.nightPage ? [{ type: "memory.night_scan" as const }] : []),
  ]);
}

/** One relationship's night (packages/harness memory/night.ts); the first text it wrote is queued for the morning. */
export async function night(env: Env, job: Extract<Job, { type: "memory.night" }>): Promise<void> {
  const ctx = jobCtx(env);
  const model = await modelFor(env, ctx.config, job.characterId);
  const out = await runNight(env.DB_CORE, model, vectorStore(env), job, (id, limit) => env.CONVERSATION.getByName(id).chatLines(limit), await ctx.config.get("ai.default_timezone", "UTC"));
  if (out.firstText) await dispatchFirstText(ctx.jobs, { type: "character.first_text", characterId: job.characterId, userId: job.userId, conversationId: out.firstText.conversationId, at: out.firstText.at });
}

/** One-off backfill of relationships.conversation_id (admin maintenance), a page per run. */
export async function conversationBackfill(env: Env, job: Extract<Job, { type: "memory.conversation_backfill" }>): Promise<void> {
  const ctx = jobCtx(env);
  await harnessConfig(ctx.config);
  const next = await backfillConversations(env.DB_CORE, job.after ?? ["", ""], BACKFILL_PAGE, await ctx.config.get("ai.default_timezone", "UTC"));
  if (next) await ctx.jobs.dispatch({ type: "memory.conversation_backfill", after: next });
}

const BACKFILL_PAGE = 100;
