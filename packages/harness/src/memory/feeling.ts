import { stripFences, type ModelProvider } from "@app/model";
import { config } from "../config";
import checkMd from "../data/prompts/memory/feeling-check.md?raw";

// A Character's feeling about one person, carried from one night to the next. The night writes it; a reply on a
// normal turn is shown what is still fresh of it. Ported from Emberlit's dream/feeling.ts and dream/feelingCheck.ts.

/** As stored in `relationships.feeling`. `day` is the person's local day of the chat the night read. */
export interface Feeling {
  day: string;
  /** How the Character feels and why, from its own day or the chat. */
  mood: string | null;
  /** How it feels about the two of them lately. */
  lately: string | null;
  /** Small unfinished things it may pick up once, each with the day it was first written. */
  open: { text: string; day: string }[];
}

/** What a reply is shown of it. */
export interface FeelingNow {
  mood: string | null;
  lately: string | null;
  open: string[];
}

/** The feeling in the words a reply is given it in. */
export const feelingText = (f: FeelingNow): string =>
  [f.mood && `How you feel today: ${f.mood}.`, f.lately && `About the two of you lately: ${f.lately}.`, f.open.length && `Still open: ${f.open.join(" / ")}.`].filter(Boolean).join(" ");

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400_000);

/**
 * Tonight's feeling from the night's three fields. An open item written again keeps the day it was first written, and
 * one older than `openDays` is dropped, so nothing is carried for ever. "Again" is the same words.
 */
export function nextFeeling(d: FeelingNow, day: string, before: Feeling | null): Feeling | null {
  const open = d.open
    .map((text) => ({ text, day: before?.open.find((o) => o.text === text)?.day ?? day }))
    .filter((o) => daysBetween(o.day, day) < config.memory.openDays);
  return d.mood || d.lately || open.length ? { day, mood: d.mood, lately: d.lately, open } : null;
}

/** The stored column, or null when it is empty or unreadable (a reply then has no feeling to show). */
export function readFeeling(json: string | null | undefined): Feeling | null {
  if (!json) return null;
  try {
    const f = JSON.parse(json) as Feeling;
    return typeof f.day === "string" && Array.isArray(f.open) ? f : null;
  } catch {
    return null;
  }
}

/**
 * What is left of a feeling on the person's local `today`: the mood for the day after the chat only, the rest for
 * `openDays`, then nothing. No night runs after a day they didn't write, so a feeling only fades while they are away:
 * it never grows out of their silence.
 */
export function feelingOn(f: Feeling | null, today: string): FeelingNow | undefined {
  if (!f) return undefined;
  const age = daysBetween(f.day, today);
  if (age < 0 || age > config.memory.openDays) return undefined;
  const now = { mood: age <= 1 ? f.mood : null, lately: f.lately, open: f.open.filter((o) => daysBetween(o.day, today) <= config.memory.openDays).map((o) => o.text) };
  return now.mood || now.lately || now.open.length ? now : undefined;
}

/**
 * The feeling without the parts that hold the person's leaving, brevity, absence or silence against them: tomorrow's
 * reply is handed the feeling, so a grievance there is pressure waiting to happen. One small call a night per pair.
 * Never throws: with no read every part goes (fail closed), and tomorrow's reply is written as if nothing was felt.
 */
export async function withoutGrievance(model: ModelProvider, f: FeelingNow): Promise<FeelingNow> {
  const parts = [f.mood, f.lately, ...f.open];
  const listed = parts.flatMap((p, i) => (p ? [`${i}: ${p}`] : []));
  if (!listed.length) return f;
  let drop: Set<number>;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${config.memory.feelingCheckTimeoutMs} ms`)), config.memory.feelingCheckTimeoutMs)));
  try {
    const out = await Promise.race([
      // The instructions are the whole system message and the same on every call, so they are served from cache.
      model.complete({ purpose: "night", json: true, temperature: 0, maxTokens: 20, messages: [{ role: "system", content: checkMd }, { role: "user", content: listed.join("\n") }] }),
      late,
    ]);
    const answer = (JSON.parse(stripFences(out.text)) as { drop?: unknown }).drop;
    if (!Array.isArray(answer) || !answer.every((i) => Number.isInteger(i))) throw new Error("unreadable");
    drop = new Set(answer as number[]);
  } catch (e) {
    drop = new Set(parts.map((_, i) => i));
    console.log("feeling check: no read, the feeling is dropped", String(e));
  } finally {
    if (timer) clearTimeout(timer);
  }
  return { mood: drop.has(0) ? null : f.mood, lately: drop.has(1) ? null : f.lately, open: f.open.filter((_, i) => !drop.has(i + 2)) };
}
