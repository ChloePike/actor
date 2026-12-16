import { AppError, type Job } from "@app/core";
import { write, type PreparedPost } from "@app/domain/posts";
import type { Ctx } from "@app/domain/context";
import { jobCtx } from "../ctx.ts";

/**
 * Stores a post the API accepted (posts.publishAsync). A refusal (AppError: the media went to another post, the
 * parent was deleted, the reply policy changed meanwhile) is final: the author is told and the job is not retried.
 * Other errors throw, so the queue retries; the last delivery calls `writeLost`.
 */
export async function postWrite(env: Env, job: Extract<Job, { type: "posts.write" }>): Promise<void> {
  const ctx = jobCtx(env);
  const post = job.post as PreparedPost;
  try {
    await write(ctx, post, { redelivered: true });
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return failed(ctx, job.actorId, post.id, e.code);
  }
  await ctx.realtime.pendingPosts?.settle(job.actorId, post.id, null);
}

export function writeLost(env: Env, job: Extract<Job, { type: "posts.write" }>): Promise<void> {
  return failed(jobCtx(env), job.actorId, job.post.id as string, "internal");
}

async function failed(ctx: Ctx, actorId: string, postId: string, code: string): Promise<void> {
  await ctx.realtime.pendingPosts?.settle(actorId, postId, code);
  await ctx.jobs.dispatch({ type: "notify", accountId: actorId, kind: "post_failed", actorId: "", subjectId: `${postId}:${code}` });
}
