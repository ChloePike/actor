import type { Job } from "@app/core";
import { applySignal, indexItem } from "@app/domain/recommend";
import { jobCtx } from "../ctx.ts";

export async function index(env: Env, job: Extract<Job, { type: "recommend.index" }>): Promise<void> {
  await indexItem(jobCtx(env), job.subject, job.id);
}

export async function signal(env: Env, job: Extract<Job, { type: "recommend.signal" }>): Promise<void> {
  await applySignal(jobCtx(env), job);
}
