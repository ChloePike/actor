import type { Job } from "@app/core";
import { config, localHour } from "@app/harness";
import { harnessConfig, modelFor, vectorStore } from "../adapters/ai.ts";
import { nightPage, runMemoryJob, runNight, syncNoteVectors } from "../adapters/memory.ts";
import { jobCtx } from "../ctx.ts";

/** Learns from one exchange, after the reply has gone out (dispatched by character.reply). */
export async function extract(env: Env, job: Extract<Job, { type: "memory.extract" }>): Promise<void> {
  const ctx = jobCtx(env);
  const model = await modelFor(env, ctx.config);
  const lines = await env.CONVERSATION.getByName(job.conversationId).chatLines(config.harness.recentMessages);
  const ids = new Set(job.messageIds);
  // A message unsent while the job waited is gone from the chat, and nothing is learned from it.
  const theirs = lines.filter((l) => ids.has(l.id));
  if (!theirs.length) return;
  const first = lines.indexOf(theirs[0]!);
  const said = (l: (typeof lines)[number]) => `${l.senderId === job.characterId ? "Character" : "Them"}: ${l.text}`;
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
 * From the 10-minute cron: once a day, in the run that falls in the first minutes of `config.memory.nightHour` (local
 * to `ai.default_timezone`), queues the scan. The cron only sends one message; the scan and each night are queue jobs.
 */
export async function queueNight(env: Env): Promise<void> {
  const ctx = jobCtx(env);
  await harnessConfig(ctx.config);
  const now = new Date();
  if (now.getUTCMinutes() >= 10 || localHour(now, await ctx.config.get("ai.default_timezone", "UTC")) !== config.memory.nightHour) return;
  await ctx.jobs.dispatch({ type: "memory.night_scan", since: now.getTime() - config.memory.nightActiveHours * 3_600_000 });
}

/** A page of relationships due a night, one job each, and the next page. */
export async function nightScan(env: Env, job: Extract<Job, { type: "memory.night_scan" }>): Promise<void> {
  const ctx = jobCtx(env);
  await harnessConfig(ctx.config);
  const rows = await nightPage(env.DB_CORE, job.after ?? [job.since, "", ""], config.memory.nightPage);
  const last = rows.at(-1);
  await ctx.jobs.dispatchMany([
    ...rows.map((r) => ({ type: "memory.night" as const, userId: r.user_id, characterId: r.character_id })),
    ...(rows.length === config.memory.nightPage && last ? [{ type: "memory.night_scan" as const, since: job.since, after: [last.last_user_message_at, last.user_id, last.character_id] as [number, string, string] }] : []),
  ]);
}

/** One relationship's night: the story so far and the notes sorted (packages/harness memory/night.ts). */
export async function night(env: Env, job: Extract<Job, { type: "memory.night" }>): Promise<void> {
  const ctx = jobCtx(env);
  const model = await modelFor(env, ctx.config);
  await runNight(env.DB_CORE, model, vectorStore(env), job, (id, limit) => env.CONVERSATION.getByName(id).chatLines(limit), await ctx.config.get("ai.default_timezone", "UTC"));
}
