import { MEDIA_CACHE_CONTROL, episodePrefix, isEpisodeSource, quarantineKey, type Job } from "@app/core";
import { recordImage } from "@app/domain/media";
import { enqueueImageScans, heldObjects, sampled } from "@app/domain/moderation";
import { enforceVideoCap, hlsPrefix } from "@app/domain/stories";
import { purgeLater } from "../adapters/edge-cache.ts";
import { jobCtx } from "../ctx.ts";
import type { Transcoder } from "../transcoder.ts";

/**
 * Measure an uploaded image with the Images binding (decoding runs outside this Worker, so it costs no Worker CPU).
 * No thumbnail is stored: clients show the original, and a resized copy is cheaper as an on-demand transformation
 * URL on the media domain than as a stored object nobody reads yet.
 */
export async function image(env: Env, job: Extract<Job, { type: "media.image" }>): Promise<void> {
  const obj = await env.MEDIA.get(job.key);
  if (!obj) return recordImage(jobCtx(env), job.key, null);
  const info = await env.IMAGES.info(obj.body).catch(() => null); // throws for files that are not images
  await recordImage(jobCtx(env), job.key, info && "width" in info ? { width: info.width, height: info.height } : null);
}

/**
 * Delete objects of removed content; prefixes (HLS output) are listed first. R2 deletes up to 1000 keys per call. The
 * edge copies are purged by a separate job: a retry of this one would list nothing under the deleted prefixes.
 */
export async function deleteObjects(env: Env, job: Extract<Job, { type: "media.delete" }>): Promise<void> {
  const keys = [...job.keys];
  for (const prefix of job.prefixes) {
    let cursor: string | undefined;
    do {
      const page = await env.MEDIA.list({ prefix, cursor });
      keys.push(...page.objects.map((o) => o.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  for (let i = 0; i < keys.length; i += 1000) await env.MEDIA.delete(keys.slice(i, i + 1000));
  await purgeLater(env, jobCtx(env).jobs, { media: keys });
}

async function listKeys(bucket: R2Bucket, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}

/**
 * Streams one object across buckets (FixedLengthStream: R2 needs the length up front) and deletes the source. Objects
 * back in the public bucket get MEDIA_CACHE_CONTROL, whatever they were written with.
 */
async function move(from: R2Bucket, fromKey: string, to: R2Bucket, toKey: string, cacheControl?: string): Promise<void> {
  const obj = await from.get(fromKey);
  if (!obj) return;
  await to.put(toKey, obj.body.pipeThrough(new FixedLengthStream(obj.size)), { httpMetadata: cacheControl ? { ...obj.httpMetadata, cacheControl } : obj.httpMetadata });
  await from.delete(fromKey);
}

/**
 * Objects of an AI block (moderation review.ts): moved into quarantine in the private bucket, back to the public media
 * bucket after an overturn, or deleted from both. Private keys (an episode poster) move within the private bucket.
 * The row says where they belong, so a redelivered or late job only finishes the same move. Objects that leave their
 * URL (held or deleted) are purged from the edge; the purge is queued again on a redelivery, which costs only a call.
 */
export async function hold(env: Env, job: Extract<Job, { type: "media.hold" }>): Promise<void> {
  const ctx = jobCtx(env);
  const h = await heldObjects(ctx, job.blockId);
  if (!h) return;
  const q = quarantineKey("");
  const listed = async (bucket: R2Bucket, quarantined: boolean) => (await Promise.all(h.prefixes.map((p) => listKeys(bucket, quarantined ? quarantineKey(p) : p)))).flat();
  if (h.state === "restored") {
    const keys = [...h.keys.map(quarantineKey), ...(await listed(env.EPISODES, true))];
    for (const k of keys) await move(env.EPISODES, k, env.MEDIA, k.slice(q.length), MEDIA_CACHE_CONTROL);
    for (const k of h.privateKeys) await move(env.EPISODES, quarantineKey(k), env.EPISODES, k);
    return;
  }
  const live = [...h.keys, ...(await listed(env.MEDIA, false))];
  // On a redelivery, prefix objects moved by the first run are only found in quarantine; their URLs are purged too
  const quarantined = await listed(env.EPISODES, true);
  if (h.state === "held") {
    for (const k of live) await move(env.MEDIA, k, env.EPISODES, quarantineKey(k));
    for (const k of h.privateKeys) await move(env.EPISODES, k, env.EPISODES, quarantineKey(k));
  } else {
    const held = [...[...h.keys, ...h.privateKeys].map(quarantineKey), ...quarantined, ...h.privateKeys];
    for (let i = 0; i < held.length; i += 1000) await env.EPISODES.delete(held.slice(i, i + 1000));
    for (let i = 0; i < live.length; i += 1000) await env.MEDIA.delete(live.slice(i, i + 1000));
  }
  await purgeLater(env, ctx.jobs, { media: [...new Set([...live, ...quarantined.map((k) => k.slice(q.length))])], episodes: h.privateKeys });
}

/** Transcode an uploaded video to HLS, then attach the result to its post, story or episode. */
export async function transcode(env: Env, job: Extract<Job, { type: "media.transcode" }>, exec: ExecutionContext): Promise<void> {
  // Loopback namespace for this Worker's own Durable Object class.
  const transcoders = (exec.exports as { Transcoder: DurableObjectNamespace<Transcoder> }).Transcoder;
  // Episodes go to the private bucket so that locked episodes can only be played through signed URLs.
  const episode = job.target === "episode";
  const prefix = episode ? episodePrefix(job.refId) : hlsPrefix(job.key);
  await env.DB_CONTENT.prepare("UPDATE media SET status = 'processing' WHERE key = ?").bind(job.key).run();
  // Studio sources sit in the private bucket (see media.requestEpisodeSourceUpload); everything else is a public upload.
  const sourceBucket = isEpisodeSource(job.key) ? env.EPISODES_BUCKET : env.MEDIA_BUCKET;
  const r = await transcoders.getByName(job.key).run(job.key, sourceBucket, prefix, episode ? env.EPISODES_BUCKET : env.MEDIA_BUCKET);
  if (!r.ok) {
    await env.DB_CONTENT.batch([
      env.DB_CONTENT.prepare("UPDATE media SET status = 'failed' WHERE key = ?").bind(job.key),
      ...(job.target === "episode" ? [env.DB_CONTENT.prepare("UPDATE episodes SET status = 'failed' WHERE id = ? AND status = 'processing'").bind(job.refId)] : []),
    ]);
    throw new Error(`transcode failed: ${r.error}`); // retried by the queue, then dead-lettered
  }
  const stmts = [
    env.DB_CONTENT.prepare("UPDATE media SET status = 'ready', hls_key = ?, width = ?, height = ?, duration_ms = ? WHERE key = ?").bind(r.playlistKey!, r.width ?? null, r.height ?? null, r.durationMs ?? null, job.key),
  ];
  // A queue retry may succeed after an earlier attempt marked the episode failed; an episode the owner discarded or
  // took down meanwhile stays as it is.
  if (job.target === "episode") {
    stmts.push(
      env.DB_CONTENT.prepare("UPDATE episodes SET hls_key = ?, poster_key = ?, duration_ms = COALESCE(?, duration_ms), status = CASE WHEN publish_at IS NULL OR publish_at <= ? THEN 'published' ELSE 'ready' END WHERE id = ? AND status IN ('processing', 'failed')").bind(
        r.playlistKey!,
        r.posterKey ?? null,
        r.durationMs ?? null,
        Date.now(),
        job.refId,
      ),
    );
  }
  if (job.target === "story") {
    stmts.push(env.DB_CONTENT.prepare("UPDATE stories SET media = json_set(media, '$.hls', ?, '$.poster', ?) WHERE id = ?").bind(r.playlistKey!, r.posterKey ?? null, job.refId));
  }
  // A Short may have taken a generated video before its transcode was done; it gets the playlist and poster now.
  stmts.push(
    env.DB_CONTENT.prepare(
      `UPDATE posts SET media = (SELECT json_group_array(CASE WHEN json_extract(value, '$.key') = ?1 THEN (CASE WHEN ?3 IS NULL THEN json_set(value, '$.hls', ?2) ELSE json_set(value, '$.hls', ?2, '$.poster', ?3) END) ELSE json(value) END) FROM json_each(posts.media))
        WHERE id = (SELECT substr(ref, 6) FROM media WHERE key = ?1 AND ref LIKE 'post:%') AND short = 1`,
    ).bind(job.key, r.playlistKey!, r.posterKey ?? null),
  );
  await env.DB_CONTENT.batch(stmts);
  const ctx = jobCtx(env);
  if (job.target === "episode") {
    await refreshSeries(env, job.refId);
    if (r.posterKey) await ctx.jobs.dispatch({ type: "moderation.scan", subject: "episode", id: job.refId });
    return;
  }
  // The real duration is known only now; an over-long Story is removed (with its objects) and its poster notified.
  if (job.target === "story" && r.durationMs && (await enforceVideoCap(ctx, job.refId, r.durationMs))) return;
  // The poster frame goes to the image spam scan; the AI check only for generated videos and sampled uploads.
  await enqueueImageScans(ctx, job.ownerId, [job.key]);
  if (job.key.includes("/gen-") || (await sampled(ctx, job.ownerId))) await ctx.jobs.dispatch({ type: "moderation.scan", subject: "media", id: job.key });
}

/** Keep series.episodes / last_episode_at in step with published episodes and notify followers. */
export async function refreshSeries(env: Env, episodeId: string): Promise<void> {
  const e = await env.DB_CONTENT.prepare("SELECT series_id, status FROM episodes WHERE id = ?").bind(episodeId).first<{ series_id: string; status: string }>();
  if (!e || e.status !== "published") return;
  await env.DB_CONTENT.prepare(
    "UPDATE series SET episodes = (SELECT COUNT(*) FROM episodes WHERE series_id = ?1 AND status = 'published'), last_episode_at = ?2, updated_at = ?2 WHERE id = ?1",
  )
    .bind(e.series_id, Date.now())
    .run();
  const s = await env.DB_CONTENT.prepare("SELECT lead_id FROM series WHERE id = ?").bind(e.series_id).first<{ lead_id: string }>();
  const followers = await env.DB_CONTENT.prepare("SELECT account_id FROM series_follows WHERE series_id = ? LIMIT 5000").bind(e.series_id).all<{ account_id: string }>();
  const jobs = followers.results.map((f) => ({ body: { type: "notify" as const, accountId: f.account_id, kind: "episode", actorId: s?.lead_id ?? "", subjectId: episodeId }, contentType: "json" as const }));
  for (let i = 0; i < jobs.length; i += 100) await env.JOBS.sendBatch(jobs.slice(i, i + 100));
}
