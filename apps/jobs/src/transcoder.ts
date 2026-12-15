/**
 * Transcoder: one Durable Object per source file, each driving an ffmpeg container.
 * The container reads the source from `sourceBucket` and writes HLS output to `outputBucket` over the S3 API,
 * so video bytes never pass through a Worker. The container stops after a short idle period.
 */
import { DurableObject } from "cloudflare:workers";

export interface TranscodeResult {
  ok: boolean;
  playlistKey?: string;
  posterKey?: string;
  durationMs?: number;
  width?: number;
  height?: number;
  error?: string;
}

export class Transcoder extends DurableObject<Env> {
  async run(sourceKey: string, sourceBucket: string, outputPrefix: string, outputBucket: string): Promise<TranscodeResult> {
    const container = this.ctx.container;
    if (!container) return { ok: false, error: "container not attached" };
    if (!container.running) {
      container.start({
        image: container.images.ffmpeg!,
        enableInternet: true,
        env: {
          R2_ENDPOINT: `https://${this.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
          R2_BUCKET: this.env.MEDIA_BUCKET,
          AWS_ACCESS_KEY_ID: this.env.R2_ACCESS_KEY_ID,
          AWS_SECRET_ACCESS_KEY: this.env.R2_SECRET_ACCESS_KEY,
        },
      });
      await container.setInactivityTimeout(60_000);
    }
    const port = container.getTcpPort(8080);
    // The server inside the container may need a moment to listen.
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const res = await port.fetch("http://container/transcode", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ source: sourceKey, sourceBucket, prefix: outputPrefix, outBucket: outputBucket }),
        });
        return (await res.json()) as TranscodeResult;
      } catch (e) {
        if (attempt === 19) return { ok: false, error: String(e) };
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    return { ok: false, error: "unreachable" };
  }
}
