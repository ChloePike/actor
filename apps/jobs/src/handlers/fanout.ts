import type { Job } from "@app/core";
import { followerIdsPage } from "@app/domain/graph";
import { one } from "@app/db";

const PAGE = 400;

/**
 * Fan-out on write into each follower's UserHub timeline. One page per job run keeps every
 * invocation well under the subrequest limit; the next page is re-enqueued as a new job.
 */
export async function fanoutPost(env: Env, job: Extract<Job, { type: "fanout.post" }>): Promise<void> {
  let createdAt = job.createdAt;
  if (!createdAt) {
    const p = await one<{ created_at: number }>(env.DB_CONTENT, "SELECT created_at FROM posts WHERE id = ? AND status = 'published'", job.postId);
    if (!p) return;
    createdAt = p.created_at;
  }
  const ids = await followerIdsPage(env.DB_CORE, job.authorId, job.after ?? null, PAGE);
  const recipients = job.after ? ids : [job.authorId, ...ids];
  const item = [{ postId: job.postId, authorId: job.authorId, createdAt }];
  await Promise.allSettled(recipients.map((id) => env.USER_HUB.getByName(id).timelinePush(item)));
  if (ids.length === PAGE) await env.JOBS.send({ ...job, createdAt, after: ids[ids.length - 1] }, { contentType: "json" });
}
