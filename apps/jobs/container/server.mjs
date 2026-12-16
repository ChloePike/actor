// Transcoding server inside the container. Downloads the source from R2, runs ffmpeg to produce
// a two-rendition HLS ladder (720p and 480p) plus a poster frame, and uploads the output to R2.
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

// MEDIA_CACHE_CONTROL in @app/core (this image does not load workspace packages): bounds how long a deleted or
// quarantined object stays cached at the edge if its purge fails. Episode output is served by the web Worker, which
// sets its own headers.
const CACHE_CONTROL = "public, max-age=3600";
const s3 = new S3Client({ region: "auto", endpoint: process.env.R2_ENDPOINT });
const bucket = process.env.R2_BUCKET;

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err}`))));
  });
}

// Sources are read from sourceBucket and output goes to outBucket; studio sources and episode output both live in the
// private episodes bucket, everything else in the public media bucket (R2_BUCKET).
async function transcode(source, sourceBucket, prefix, outBucket) {
  const dir = await mkdtemp(join(tmpdir(), "tc-"));
  try {
    const input = join(dir, "source");
    const obj = await s3.send(new GetObjectCommand({ Bucket: sourceBucket, Key: source }));
    await pipeline(obj.Body, createWriteStream(input));

    const probe = JSON.parse(await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", input]));
    const width = probe.streams?.[0]?.width ?? 0;
    const height = probe.streams?.[0]?.height ?? 0;
    const durationMs = Math.round(Number(probe.format?.duration ?? 0) * 1000);
    // Generated videos (Seedance) have no audio track; the stream map may only name streams that exist
    const audio = (await run("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", input])).trim() !== "";

    const out = join(dir, "out");
    await run("mkdir", ["-p", join(out, "720"), join(out, "480")]);
    // Renditions are named by their short side (a vertical Short's 720 is 720 wide)
    await run("ffmpeg", [
      "-y", "-i", input,
      "-filter_complex", "[0:v]split=2[a][b];[a]scale='if(gt(iw,ih),-2,min(720,iw))':'if(gt(iw,ih),min(720,ih),-2)'[v720];[b]scale='if(gt(iw,ih),-2,min(480,iw))':'if(gt(iw,ih),min(480,ih),-2)'[v480]",
      ...(audio ? ["-map", "[v720]", "-map", "0:a", "-map", "[v480]", "-map", "0:a"] : ["-map", "[v720]", "-map", "[v480]"]),
      "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "main", "-crf", "23", "-g", "48", "-sc_threshold", "0",
      ...(audio ? ["-c:a", "aac", "-b:a", "128k", "-ac", "2"] : []),
      "-f", "hls", "-hls_time", "4", "-hls_playlist_type", "vod",
      "-hls_segment_filename", join(out, "%v", "seg_%04d.ts"),
      "-master_pl_name", "master.m3u8",
      "-var_stream_map", audio ? "v:0,a:0,name:720 v:1,a:1,name:480" : "v:0,name:720 v:1,name:480",
      join(out, "%v", "index.m3u8"),
    ]);
    await run("ffmpeg", ["-y", "-ss", "1", "-i", input, "-frames:v", "1", "-q:v", "3", join(out, "poster.jpg")]);

    const files = await readdir(out, { recursive: true, withFileTypes: true });
    for (const f of files) {
      if (!f.isFile()) continue;
      const full = join(f.parentPath, f.name);
      const rel = full.slice(out.length + 1);
      const type = rel.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : rel.endsWith(".ts") ? "video/mp2t" : "image/jpeg";
      await s3.send(new PutObjectCommand({ Bucket: outBucket, Key: `${prefix}/${rel}`, Body: createReadStream(full), ContentType: type, CacheControl: CACHE_CONTROL }));
    }
    return { ok: true, playlistKey: `${prefix}/master.m3u8`, posterKey: `${prefix}/poster.jpg`, durationMs, width, height };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/transcode") {
    res.writeHead(404).end();
    return;
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  try {
    const { source, sourceBucket, prefix, outBucket } = JSON.parse(body);
    const result = await transcode(source, sourceBucket ?? bucket, prefix, outBucket ?? bucket);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
  } catch (e) {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: String(e) }));
  }
}).listen(8080);
