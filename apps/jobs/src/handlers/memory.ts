import type { Job } from "@app/core";
import { config } from "@app/harness";
import { modelFor, vectorStore } from "../adapters/ai.ts";
import { runMemoryJob, syncNoteVectors } from "../adapters/memory.ts";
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
