import type { Job } from "@app/core";
import { followerIdsPage, subscribersPage } from "@app/domain/graph";
import { fanInThreshold } from "@app/domain/posts";
import { jobCtx } from "../ctx.ts";
import { one } from "@app/db";

const PAGE = 400;

/**
 * Fan-out on write into each follower's UserHub timeline. One page per job run keeps every
 * invocation well under the subrequest limit; the next page is re-enqueued as a new job. Large accounts are read on
 * demand by their followers instead (posts.following), so only the author's own timeline gets the post.
 */
export async function fanoutPost(env: Env, job: Extract<Job, { type: "fanout.post" }>): Promise<void> {
  let createdAt = job.createdAt;
  if (!createdAt || !job.after) {
    const p = await one<{ created_at: number; visibility: string }>(env.DB_CONTENT, "SELECT created_at, visibility FROM posts WHERE id = ? AND status = 'published'", job.postId);
    if (!p) return;
    createdAt ??= p.created_at;
    // Only-me posts go to the author's own timeline; followers-only posts fan out as usual (followers are the audience).
    if (p.visibility === "private") {
      await env.USER_HUB.getByName(job.authorId).timelinePush([{ postId: job.postId, authorId: job.authorId, createdAt }], false);
      return;
    }
  }
  if (!job.after) {
    const a = await one<{ followers: number }>(env.DB_CORE, "SELECT followers FROM accounts WHERE id = ?", job.authorId);
    if (a && a.followers >= (await fanInThreshold(jobCtx(env)))) {
      await env.USER_HUB.getByName(job.authorId).timelinePush([{ postId: job.postId, authorId: job.authorId, createdAt }], false);
      return;
    }
  }
  const ids = await followerIdsPage(env.DB_CORE, job.authorId, job.after ?? null, PAGE);
  const recipients = job.after ? ids : [job.authorId, ...ids];
  const item = [{ postId: job.postId, authorId: job.authorId, createdAt }];
  await Promise.allSettled(recipients.map((id) => env.USER_HUB.getByName(id).timelinePush(item, id !== job.authorId)));
  if (ids.length === PAGE) await env.JOBS.send({ ...job, createdAt, after: ids[ids.length - 1] }, { contentType: "json" });
}

/**
 * new_post notifications for the author's post subscribers who are in the post's audience (graph.subscribersPage);
 * only-me posts notify nobody. One page per run, like the fan-out.
 */
export async function notifySubscribers(env: Env, job: Extract<Job, { type: "notify.subscribers" }>): Promise<void> {
  const p = await one<{ visibility: string; author_private: number }>(env.DB_CONTENT, "SELECT visibility, author_private FROM posts WHERE id = ? AND status = 'published'", job.postId);
  if (!p || p.visibility === "private") return;
  const ctx = jobCtx(env);
  const ids = await subscribersPage(ctx, job.authorId, p.visibility === "followers" || !!p.author_private, job.after ?? null, PAGE);
  await ctx.jobs.dispatchMany(ids.map((accountId) => ({ type: "notify" as const, accountId, kind: "new_post", actorId: job.authorId, subjectId: job.postId })));
  if (ids.length === PAGE) await ctx.jobs.dispatch({ ...job, after: ids[ids.length - 1] });
}
