import { ModelError } from "./provider.ts";
import type { Route } from "./router.ts";

/**
 * Generated media. Every call names its purpose, and the purpose picks backend and model (admin config
 * `ai.media_models`), like text completions:
 *   image    text to image
 *   image_ref  image from reference pictures (a Character's look); the references are public https URLs
 *   video    text or first frame to video (asynchronous: start, poll, fetch)
 */
export const MEDIA_PURPOSES = ["image", "image_ref", "video"] as const;
export type MediaPurpose = (typeof MEDIA_PURPOSES)[number];

export interface ImageRequest {
  purpose: "image" | "image_ref";
  prompt: string;
  /** Public https URLs of reference pictures (image_ref only); at most 5 */
  references?: string[];
  /** WIDTHxHEIGHT */
  size?: string;
  /** Same key for a retry of the same request, so it is not generated (or billed) twice */
  idempotencyKey: string;
}

/** A generated picture: a short-lived URL to copy from at once, or the bytes. */
export interface GeneratedFile {
  url?: string;
  bytes?: Uint8Array;
  contentType: string;
  costUsd?: number;
}

export interface VideoRequest {
  prompt: string;
  seconds: number;
  resolution: string;
  /** First frame, a public https URL */
  firstFrame?: string;
  idempotencyKey: string;
}

export interface VideoJob {
  id: string;
  status: "queued" | "in_progress" | "completed" | "failed";
  error?: string;
  costUsd?: number;
}

/** One way of reaching media models. Each method is optional; a route to a backend without it fails its calls. */
export interface MediaBackend {
  image?(req: ImageRequest, model: string): Promise<GeneratedFile>;
  startVideo?(req: VideoRequest, model: string): Promise<VideoJob>;
  video?(id: string): Promise<VideoJob>;
  /** The finished video's bytes (the signed link it redirects to is valid for minutes, so callers store it at once) */
  videoContent?(id: string, variant: "video" | "thumbnail"): Promise<GeneratedFile>;
}

/** Hyperouter (https://hyperouter.app/docs): OpenAI-style images and asynchronous videos, keyed by `LLM_API_KEY`. */
export class HyperouterMediaBackend implements MediaBackend {
  constructor(private readonly opts: { baseUrl: string; apiKey: string; moderation?: string; fetchImpl?: typeof fetch }) {}

  async image(req: ImageRequest, model: string): Promise<GeneratedFile> {
    // Six reference pictures of a Character plus an image-to-image source. Our scan reads every result before it is used.
    const refs = req.references?.slice(0, 7) ?? [];
    const res = await this.call(refs.length ? "/images/edits" : "/images/generations", {
      method: "POST",
      idempotencyKey: req.idempotencyKey,
      body: { model, prompt: req.prompt, size: req.size ?? "1024x1024", ...this.moderation(), ...(refs.length ? { images: refs.map((image_url) => ({ image_url })) } : {}) },
    });
    const out = (await res.json()) as { data?: Array<{ url?: string }>; usage?: { cost?: number } };
    const url = out.data?.[0]?.url;
    if (!url) throw new ModelError("Image generation returned no image");
    return { url, contentType: "image/jpeg", costUsd: out.usage?.cost };
  }

  async startVideo(req: VideoRequest, model: string): Promise<VideoJob> {
    const res = await this.call("/videos", {
      method: "POST",
      idempotencyKey: req.idempotencyKey,
      body: { model, prompt: req.prompt, seconds: req.seconds, resolution: req.resolution, ...this.moderation(), ...(req.firstFrame ? { input_reference: { image_url: req.firstFrame } } : {}) },
    });
    return videoJob(await res.json());
  }

  async video(id: string): Promise<VideoJob> {
    return videoJob(await (await this.call(`/videos/${encodeURIComponent(id)}`, { method: "GET" })).json());
  }

  async videoContent(id: string, variant: "video" | "thumbnail"): Promise<GeneratedFile> {
    const res = await this.call(`/videos/${encodeURIComponent(id)}/content?variant=${variant}`, { method: "GET" });
    return { bytes: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get("content-type") ?? (variant === "video" ? "video/mp4" : "image/jpeg") };
  }

  private moderation(): { moderation?: string } {
    return this.opts.moderation ? { moderation: this.opts.moderation } : {};
  }

  private async call(path: string, init: { method: string; body?: Record<string, unknown>; idempotencyKey?: string }): Promise<Response> {
    const res = await (this.opts.fetchImpl ?? fetch)(`${this.opts.baseUrl.replace(/\/$/, "")}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${this.opts.apiKey}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.idempotencyKey ? { "idempotency-key": init.idempotencyKey } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      redirect: "follow",
    });
    if (!res.ok) {
      const text = await res.text();
      let code: string | undefined;
      try {
        code = (JSON.parse(text) as { error?: { code?: string } }).error?.code;
      } catch {
        code = undefined;
      }
      throw new ModelError(`Media call failed (${res.status}${code ? ` ${code}` : ""}): ${text.slice(0, 300)}`, res.status, code);
    }
    return res;
  }
}

function videoJob(v: unknown): VideoJob {
  const o = v as { id?: string; status?: VideoJob["status"]; error?: { code?: string; message?: string } | null; usage?: { cost?: number } | null };
  if (!o.id || !o.status) throw new ModelError("Video call returned no job");
  return { id: o.id, status: o.status, ...(o.error ? { error: o.error.code ?? o.error.message ?? "failed" } : {}), ...(o.usage?.cost !== undefined ? { costUsd: o.usage.cost } : {}) };
}

/** The media side of the model layer as the apps use it. */
export interface MediaModels {
  image(req: ImageRequest): Promise<GeneratedFile>;
  startVideo(req: VideoRequest): Promise<VideoJob>;
  video(id: string): Promise<VideoJob>;
  videoContent(id: string, variant: "video" | "thumbnail"): Promise<GeneratedFile>;
}

/** One media call as reported after it settles, with the text calls' `onCall`. */
export interface MediaCall {
  purpose: MediaPurpose;
  provider: string;
  model: string;
  ok: boolean;
  latencyMs: number;
  costUsd?: number;
}

export function routedMedia(opts: { routes: Record<MediaPurpose, Route>; backends: Record<string, MediaBackend | undefined>; onCall?: (call: MediaCall) => void }): MediaModels {
  const backend = (purpose: MediaPurpose) => {
    const route = opts.routes[purpose];
    const b = opts.backends[route.provider];
    if (!b) throw new ModelError(`No media backend "${route.provider}" is configured`, 501, "unsupported");
    return { route, b };
  };
  const logged = async <T extends { costUsd?: number }>(purpose: MediaPurpose, run: (b: MediaBackend, model: string) => Promise<T> | undefined): Promise<T> => {
    const { route, b } = backend(purpose);
    const started = Date.now();
    let out: T | undefined;
    try {
      const p = run(b, route.model);
      if (!p) throw new ModelError(`Backend "${route.provider}" does not do ${purpose}`, 501, "unsupported");
      out = await p;
      return out;
    } finally {
      opts.onCall?.({ purpose, provider: route.provider, model: route.model, ok: !!out, latencyMs: Date.now() - started, costUsd: out?.costUsd });
    }
  };
  return {
    image: (req) => logged(req.purpose, (b, model) => b.image?.(req, model)),
    startVideo: (req) => {
      const [min, max] = opts.routes.video.seconds ?? [req.seconds, req.seconds];
      return logged("video", (b, model) => b.startVideo?.({ ...req, seconds: Math.min(max, Math.max(min, req.seconds)) }, model));
    },
    // Polls and downloads are not billed calls; they go to the video route's backend unlogged.
    async video(id) {
      const { b } = backend("video");
      if (!b.video) throw new ModelError("Video backend cannot poll", 501, "unsupported");
      return b.video(id);
    },
    async videoContent(id, variant) {
      const { b } = backend("video");
      if (!b.videoContent) throw new ModelError("Video backend cannot fetch", 501, "unsupported");
      return b.videoContent(id, variant);
    },
  };
}
