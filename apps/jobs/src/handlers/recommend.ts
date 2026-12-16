import type { Job } from "@app/core";
import { recordHeat } from "@app/domain/creator";
import { applySignal, indexItem } from "@app/domain/recommend";
import { jobCtx } from "../ctx.ts";

export async function index(env: Env, job: Extract<Job, { type: "recommend.index" }>): Promise<void> {
  await indexItem(jobCtx(env), job.subject, job.id);
}

/** Interests and affinity in the UserHub, and the heat of whose content it was (creator heat pool) */
export async function signal(env: Env, job: Extract<Job, { type: "recommend.signal" }>): Promise<void> {
  const ctx = jobCtx(env);
  await Promise.all([applySignal(ctx, job), recordHeat(ctx, job)]);
}
