import type { GeneratedFile, ImageRequest, MediaModels, VideoJob, VideoRequest } from "./media.ts";
import type { CompletionRequest, CompletionResult, ModelProvider } from "./provider.ts";

export type Script = (req: CompletionRequest) => string | Promise<string>;

/**
 * Deterministic provider for tests. The default script answers replies with a short in-character line and returns
 * empty JSON for the utility calls.
 */
export class ScriptedProvider implements ModelProvider {
  readonly calls: CompletionRequest[] = [];
  /**
   * The read of our own texts (harness ownCheck) runs beside nearly every reply, so it is answered apart from the
   * script and kept out of `calls`: a test that is about it sets `own` and looks at `ownChecks`.
   */
  own: Script = () => "{}";
  readonly ownChecks: CompletionRequest[] = [];

  constructor(private readonly script: Script = defaultScript) {}

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    if (req.purpose === "owncheck") {
      this.ownChecks.push(req);
      return { text: await this.own(req) };
    }
    this.calls.push(req);
    return { text: await this.script(req) };
  }

  /** Words and CJK pairs hashed into 256 dimensions: texts that share words lie near each other, as with a real model. */
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => {
      const v = new Array<number>(256).fill(0);
      const lower = text.toLowerCase();
      const terms = [...(lower.match(/\p{Script=Latin}{3,}/gu) ?? []), ...[...(lower.match(/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+/g) ?? [])].flatMap((r) => [...r].slice(1).map((c, i) => r[i] + c))];
      for (const t of terms) {
        let h = 2166136261;
        for (const ch of t) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
        const i = (h >>> 0) % 256;
        v[i] = v[i]! + 1;
      }
      return v;
    });
  }
}

function defaultScript(req: CompletionRequest): string {
  switch (req.purpose) {
    case "reply":
    case "reply_nsfw": {
      const last = [...req.messages].reverse().find((m) => m.role === "user");
      const texts = last ? ["mm. tell me more about that.", `(you said: "${last.content.slice(0, 60)}")`] : ["hey."];
      return req.json ? JSON.stringify({ bubbles: texts }) : texts.join("\n\n");
    }
    case "memory":
      return JSON.stringify({ ops: [] });
    case "night":
      return JSON.stringify({});
    case "owncheck":
      return JSON.stringify({});
    case "check":
      return JSON.stringify({ unsupported: false, banned: false, ok: true });
    case "classify":
      return JSON.stringify({ l: [] });
    case "locate":
      return JSON.stringify({ c: "", p: 0 });
    case "comment":
      return "love this.";
    case "post":
      return "long day, good coffee.";
    case "moderation":
    case "moderation_image":
      return JSON.stringify({ labels: [] });
    case "image_text":
      return JSON.stringify({ results: (req.images ?? []).map((_, i) => ({ i, text: "", qr: false })) });
    case "copy": {
      const draft = req.messages.at(-1)?.content ?? "";
      return JSON.stringify({ text: draft.trim(), hashtags: ["daily", "photo"] });
    }
  }
}

/** A 1x1 PNG */
const PIXEL = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

/** Deterministic media for tests and local dev: a pixel for every image, a video that is done at the first poll. */
export class ScriptedMedia implements MediaModels {
  readonly calls: Array<{ kind: "image" | "video"; req: ImageRequest | VideoRequest }> = [];

  async image(req: ImageRequest): Promise<GeneratedFile> {
    this.calls.push({ kind: "image", req });
    return { bytes: PIXEL, contentType: "image/png" };
  }
  async startVideo(req: VideoRequest): Promise<VideoJob> {
    this.calls.push({ kind: "video", req });
    return { id: `scripted-${req.idempotencyKey}`, status: "queued" };
  }
  async video(id: string): Promise<VideoJob> {
    return { id, status: "completed" };
  }
  async videoContent(_id: string, variant: "video" | "thumbnail"): Promise<GeneratedFile> {
    return variant === "video" ? { bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), contentType: "video/mp4" } : { bytes: PIXEL, contentType: "image/png" };
  }
}
