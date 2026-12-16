import { stripFences, type ChatMessage, type CompletionRequest } from "@app/model";
import { config } from "../config";

// A reply comes back as JSON (`reply-format.md`): the plan and the texts. A reply that isn't that JSON is read as text.

export interface Reply {
  /** The texts as written, a blank line between them; `reviewReply` reads them raw and splits them into bubbles. */
  text: string;
  /** The shape it chose before writing (base.md "Your plan"), when it wrote one. */
  plan?: Plan;
}

export interface Plan {
  /** "long": one message as long as the moment needs (a scene, a letter), offered only on a turn `mayWriteLong` allows. */
  form: "texts" | "long";
  texts: number;
  hook: "none" | "question" | "opinion" | "own" | "callback";
  emojiFirst: boolean;
  slang: boolean;
  /** Ids of the recall candidates ("Right now") the reply brings up; the reply job counts them. */
  recall?: string[];
  /** Seconds it waits after reading before it starts typing; `pacer().delay` clamps it. */
  delaySeconds?: number;
}

export const NO_REPLY: Reply = { text: "" };

/**
 * The reply-model call for a reply prompt: JSON mode, so the answer parses as a `Reply`. `long`: `mayWriteLong` holds.
 * `explicit`: the turn may be explicit (`classify(...).explicit`), which goes to its own route (`reply_nsfw`).
 */
export const replyRequest = (messages: ChatMessage[], long?: boolean, explicit?: boolean): CompletionRequest => ({
  purpose: explicit ? "reply_nsfw" : "reply",
  messages,
  maxTokens: long ? config.harness.maxLongReplyTokens : config.harness.maxReplyTokens,
  temperature: config.harness.replyTemperature,
  json: true,
});

/**
 * The reply in a reply model's answer. JSON as `reply-format.md` asks; anything else (a provider without JSON mode, a
 * model that ignored the format) is read as the texts, and logged.
 */
export function parseReply(raw: string): Reply {
  const json = readJson(raw);
  if (!json && raw.trim()) console.warn(`reply: not the JSON asked for, read as text: ${raw.slice(0, 80)}`);
  const texts = json ? json.bubbles : [raw];
  const plan = json && readPlan(json.plan);
  return { text: texts.map((t) => t.trim()).filter(Boolean).join("\n\n"), ...(plan && { plan }) };
}

function readJson(raw: string): { bubbles: string[]; plan: unknown } | null {
  try {
    const v = JSON.parse(stripFences(raw)) as { bubbles?: unknown; plan?: unknown } | null;
    if (!v || typeof v !== "object") return null;
    // Any other object is still JSON, never text to send.
    const bubbles = Array.isArray(v.bubbles) ? v.bubbles.filter((b): b is string => typeof b === "string") : [];
    return { bubbles, plan: v.plan };
  } catch {
    return null;
  }
}

const HOOKS: Plan["hook"][] = ["none", "question", "opinion", "own", "callback"];

function readPlan(v: unknown): Plan | null {
  const p = v as Partial<Record<keyof Plan, unknown>> | null;
  if (!p || typeof p !== "object" || typeof p.texts !== "number") return null;
  const recall = Array.isArray(p.recall) ? p.recall.filter((id): id is string => typeof id === "string").slice(0, config.memory.recallPool) : [];
  const delay = typeof p.delaySeconds === "number" && Number.isFinite(p.delaySeconds) ? Math.max(0, Math.round(p.delaySeconds)) : 0;
  return {
    form: p.form === "long" ? "long" : "texts",
    texts: p.texts,
    hook: HOOKS.includes(p.hook as Plan["hook"]) ? (p.hook as Plan["hook"]) : "none",
    emojiFirst: p.emojiFirst === true,
    slang: p.slang === true,
    ...(recall.length && { recall }),
    ...(delay && { delaySeconds: delay }),
  };
}

/** The wait a reply's plan chose (`Plan.delaySeconds`), read from the raw answer; 0 when it chose none or isn't JSON. */
export function plannedDelay(raw: string): number {
  return readPlan(readJson(raw)?.plan)?.delaySeconds ?? 0;
}
