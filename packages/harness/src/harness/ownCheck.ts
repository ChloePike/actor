import { stripFences, type ModelProvider } from "@app/model";
import * as v from "valibot";
import { config } from "../config";
import type { ChatLine } from "../types";
import ownTextsMd from "../data/prompts/review/own-texts.md?raw";

// What our own texts mean is read by a model, never by word lists: one small call with a fixed prefix
// (prompts/review/own-texts.md, served from cache), the texts and a few chat lines last, compact JSON out.
// Replies are read for pressure, role, a past taken for granted and the hour; a text a Character sends unasked (a
// check-in, a comment) for pressure.

const LABELS = ["pressure", "role", "assumes", "hour"] as const;
export type OwnLabel = (typeof LABELS)[number];
/** Per label, the texts it holds for. */
export type OwnRead = Record<OwnLabel, Set<string>>;

const Answer = v.record(v.string(), v.unknown());

export interface OwnContext {
  /** The chat before a reply, oldest first: "assumes" and "hour" are read against it. */
  chat?: ChatLine[];
}

/** The read of `texts`, or null (logged) when it is late, fails or is unreadable. */
export async function readOwnTexts(model: ModelProvider, texts: string[], ctx: OwnContext = {}): Promise<OwnRead | null> {
  const read = Object.fromEntries(LABELS.map((l) => [l, new Set<string>()])) as OwnRead;
  if (!texts.length) return read;
  const chat = ctx.chat?.slice(-config.harness.ownCheckLines).map((l) => `${l.isUser ? "Them" : l.speaker}: ${l.body}`);
  const content = [
    chat?.length ? `Chat, oldest first:\n${chat.join("\n")}` : "",
    `Texts:\n${texts.map((t, i) => `${i}: ${t}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${config.harness.ownCheckTimeoutMs} ms`)), config.harness.ownCheckTimeoutMs)));
  try {
    const out = await Promise.race([
      model.complete({ purpose: "owncheck", json: true, temperature: 0, maxTokens: 60, hedgeAfterMs: config.harness.ownCheckHedgeMs, messages: [{ role: "system", content: ownTextsMd }, { role: "user", content }] }),
      late,
    ]);
    const answer = v.parse(Answer, JSON.parse(stripFences(out.text)));
    for (const label of LABELS) {
      const at = answer[label];
      if (at === undefined) continue;
      if (!Array.isArray(at)) throw new Error(`unreadable ${label}`);
      for (const i of at) if (typeof i === "number" && texts[i] !== undefined) read[label].add(texts[i]);
    }
    return read;
  } catch (e) {
    console.log("own check: no read", String(e));
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * For each of `texts` a Character would send unasked, whether it must not go: one of `labels` holds, or there is no
 * read. Nothing is lost by not sending an unasked text, so an unread one never goes.
 */
export async function unsendable(model: ModelProvider, texts: string[], labels: OwnLabel[] = ["pressure"], ctx: OwnContext = {}): Promise<boolean[]> {
  const read = await readOwnTexts(model, texts, ctx);
  if (!read && texts.length) console.log("own check: unasked texts held back unread", JSON.stringify({ texts: texts.length }));
  return texts.map((t) => !read || labels.some((l) => read[l].has(t)));
}
