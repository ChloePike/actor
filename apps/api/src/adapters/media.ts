import { PLAYBACK_TTL_SEC, QUARANTINE_URL_TTL_SEC, playbackPath, posterPath, quarantinePath, signPlayback, signQuarantine, type MediaStore } from "@app/core";
import { AwsClient } from "aws4fetch";

let client: AwsClient | null = null;

/**
 * R2 via its S3-compatible endpoint: presigned PUT URLs let browsers upload directly.
 * Public reads go through a custom domain on the bucket (MEDIA_ORIGIN), cached at the edge.
 * Episodes are the exception: they sit in a private bucket and play through signed /play/ URLs on the site host.
 */
export function r2MediaStore(env: Env): MediaStore {
  return {
    async presignPut({ key, contentType, bucket = "media" }) {
      client ??= new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" });
      const url = new URL(`https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${bucket === "episodes" ? env.EPISODES_BUCKET : env.MEDIA_BUCKET}/${key}`);
      url.searchParams.set("X-Amz-Expires", "600");
      const signed = await client.sign(new Request(url, { method: "PUT", headers: { "content-type": contentType } }), { aws: { signQuery: true } });
      return { url: signed.url, headers: { "content-type": contentType } };
    },
    publicUrl(key) {
      return `${env.MEDIA_ORIGIN}/${key}`;
    },
    async episodePlaybackUrl(episodeId) {
      const token = await signPlayback(env.PLAYBACK_SECRET, episodeId, Math.floor(Date.now() / 1000) + PLAYBACK_TTL_SEC);
      return env.PUBLIC_ORIGIN + playbackPath(episodeId, token);
    },
    episodePosterUrl(episodeId) {
      return env.PUBLIC_ORIGIN + posterPath(episodeId);
    },
    async quarantineUrl(key) {
      const token = await signQuarantine(env.PLAYBACK_SECRET, key, Math.floor(Date.now() / 1000) + QUARANTINE_URL_TTL_SEC);
      return env.PUBLIC_ORIGIN + quarantinePath(key, token);
    },
  };
}
