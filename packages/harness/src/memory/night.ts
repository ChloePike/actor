import { stripFences, type ChatMessage, type ModelProvider } from "@app/model";
import { config } from "../config";
import { fill } from "../fill";
import { plainText } from "../harness/bubbles";
import { localDay } from "../time";
import storyMd from "../data/prompts/memory/story.md?raw";
import sortMd from "../data/prompts/memory/sort.md?raw";
import type { ChatLine, Memory } from "../types";
import { candidateLine } from "./pool";
import { buildScrubPrompt, mentioning, parseScrub } from "./scrub";
import { alwaysKept, weekdayDate } from "./select";

// The nightly memory pass, ported from Emberlit's dream and recap: the story summary is rewritten from the day's chat,
// and the notes are sorted the way sleep does (merge, fade, weigh). The model proposes; code applies a proposal only
// inside the guards below. The guards are the only rules code has about a note; whether one matters is the model's
// call. Emberlit's dream also wrote a first text, a mood, intentions and moments; none of those exist here.

/** The night's proposals for the notes, as parsed. */
export interface Proposals {
  merge: { ids: string[]; text: string }[];
  fade: string[];
  weigh: Record<string, number>;
}

/** Notes the extractor tagged sad or hurt (memory/extract.ts): where talk of self-harm lands. Its tag, not the words, says so. */
const painful = (m: Memory): boolean => m.feeling === "sad" || m.feeling === "hurt";

/**
 * Notes sleep never folds or lets go: those that always stay in a prompt (boundaries, preferences, the Character's own
 * words, weight 3), what is theirs alone (a game and its state, kept as it is), and what hurt.
 */
export const guarded = (m: Memory): boolean => alwaysKept(m) || !!m.ours || painful(m);

/** Whether the night may touch the note at all: not guarded, and not one they asked never to have brought up. */
const free = (m: Memory | undefined): m is Memory => !!m && !guarded(m) && !m.quiet;

export interface Consolidation {
  merges: { ids: string[]; text: string; from: Memory[] }[];
  fades: string[];
  weighs: [string, number][];
}

/** The proposals that pass the guards. `notes` are the ones the night was shown, by id; any other id is ignored. */
export function consolidate(p: Proposals, notes: Memory[]): Consolidation {
  const byId = new Map(notes.map((m) => [m.id, m]));
  const used = new Set<string>();
  const merges: Consolidation["merges"] = [];
  for (const g of p.merge.slice(0, config.memory.nightMaxMerges)) {
    const from = [...new Set(g.ids)].filter((id) => !used.has(id)).map((id) => byId.get(id)).filter(free);
    const text = plainText(g.text).slice(0, config.memory.maxGistChars);
    // One gist per subject and scope: a global note and one Character's never become one.
    if (from.length < 2 || !text || new Set(from.map((m) => m.scope)).size > 1) continue;
    for (const m of from) used.add(m.id);
    merges.push({ ids: from.map((m) => m.id), text, from });
  }
  // Only what was small when it was noted fades, and weights only rise: in Emberlit's 300-turn benchmark the dream let
  // go a sister's move and a weekend kept free for a plan (weight 2), and lowered what a family question needed.
  // Weight 3 (always in the prompt) stays the extractor's: raised there by the night, it crowded the core.
  const fades = [...new Set(p.fade)].filter((id) => {
    const m = byId.get(id);
    return !used.has(id) && free(m) && !m.faded && (m.importance ?? 2) <= 1;
  });
  for (const id of fades) used.add(id);
  const weighs = Object.entries(p.weigh).filter(([id, w]) => {
    const m = byId.get(id);
    return !used.has(id) && free(m) && Number.isInteger(w) && w <= 2 && w > (m.importance ?? 2);
  });
  return { merges, fades, weighs };
}

/** What a gist keeps from its notes: every original (a gist folded again passes its own on), the most weight, the recalls, and a date they share. */
export function gistOf(from: Memory[]): { mergedFrom: string[]; importance: number; recalledCount: number; eventAt: string | null; createdAt: string } {
  const dates = [...new Set(from.map((m) => m.eventAt).filter((d): d is string => !!d))];
  return {
    mergedFrom: from.flatMap((m) => m.mergedFrom ?? [m.id]),
    importance: Math.max(...from.map((m) => m.importance ?? 2)),
    recalledCount: from.reduce((n, m) => n + (m.recalledCount ?? 0), 0),
    eventAt: dates.length === 1 ? dates[0]! : null,
    createdAt: from.map((m) => m.createdAt).sort()[0]!,
  };
}

/** The chat as the night reads it, each day marked when it runs over several, so nothing from an earlier day reads as just said. */
function chatLines(lines: ChatLine[], userName: string, timeZone: string): string[] {
  const dayOf = (l: ChatLine | undefined) => (l?.createdAt ? localDay(new Date(l.createdAt), timeZone) : "");
  const marked = new Set(lines.map(dayOf)).size > 1;
  return lines.flatMap((l, i) => {
    const line = `${l.isUser ? userName : l.speaker}: ${l.body}`;
    return marked && dayOf(l) !== dayOf(lines[i - 1]) ? [`[${weekdayDate(dayOf(l))}]`, line] : [line];
  });
}

function forgottenBlock(user: string, forgotten: string[]): string {
  if (!forgotten.length) return "";
  return `${user} asked to forget these. Leave them out of everything you write, even where the chat above says them:\n${forgotten.map((t) => `- ${t}`).join("\n")}`;
}

export interface NightInput {
  characterName: string;
  userName: string;
  previousStory: string | null;
  /** The relationship's notes as a prompt carries them (the core, without quiet ones). */
  notes: Memory[];
  /** The chat since the last night, oldest first. */
  lines: ChatLine[];
  /** Notes deleted lately: the chat may still say them. */
  forgotten: string[];
  now: Date;
  timeZone: string;
}

export function buildStoryPrompt(a: NightInput): ChatMessage[] {
  return [
    { role: "system", content: fill(storyMd, { user: a.userName, character: a.characterName, words: config.memory.storyWords }) },
    {
      role: "user",
      content: [
        `Previous summary: ${a.previousStory ?? "(none)"}`,
        a.notes.length ? `Notes, true now:\n${a.notes.map((m) => `- ${m.text}`).join("\n")}` : "",
        `Chat:\n${chatLines(a.lines, a.userName, a.timeZone).join("\n")}`,
        forgottenBlock(a.userName, a.forgotten),
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
}

/** The new story, or null when the answer is unreadable or empty (the previous one then stays). */
export function parseStory(raw: string): string | null {
  try {
    const v = (JSON.parse(stripFences(raw)) as { storySummary?: unknown } | null)?.storySummary;
    return typeof v === "string" && v.trim() ? v.trim().slice(0, config.memory.storyWords * 10) : null;
  } catch {
    return null;
  }
}

export function buildSortPrompt(a: NightInput & { story: string | null }): ChatMessage[] {
  const today = localDay(a.now, a.timeZone);
  return [
    { role: "system", content: fill(sortMd, { name: a.characterName, user: a.userName, maxMerges: config.memory.nightMaxMerges }) },
    {
      role: "user",
      content: [
        `The story so far: ${a.story ?? "(none)"}`,
        `Notes:\n${a.notes.map((m) => `${candidateLine(m, today, a.now)}${m.faded ? " faded" : ""}`).join("\n")}`,
        `Today's conversation:\n${chatLines(a.lines, a.userName, a.timeZone).join("\n")}`,
        forgottenBlock(a.userName, a.forgotten),
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The sorting proposals; anything unreadable is none, so a bad answer changes nothing. */
export function parseSort(raw: string): Proposals {
  let r: Record<string, unknown> = {};
  try {
    const v = JSON.parse(stripFences(raw)) as unknown;
    if (v && typeof v === "object") r = v as Record<string, unknown>;
  } catch {
    // none
  }
  const merge = (Array.isArray(r.merge) ? r.merge : [])
    .filter((g): g is { ids: unknown; text: unknown } => !!g && typeof g === "object")
    .map((g) => ({ ids: strings(g.ids), text: typeof g.text === "string" ? g.text : "" }))
    .filter((g) => g.ids.length && g.text);
  const weigh = r.weigh && typeof r.weigh === "object" && !Array.isArray(r.weigh) ? Object.fromEntries(Object.entries(r.weigh).filter(([, w]) => typeof w === "number")) : {};
  return { merge, fade: strings(r.fade), weigh: weigh as Record<string, number> };
}

/**
 * One relationship's night: the story rewritten, then the notes sorted against it. Lines that share words with a
 * deleted note are left out: told only to leave it out, Emberlit's recap wrote it back from the day's chat. A story
 * that still mentions one is rewritten without it, or the previous one stays. The sort is asked only when there is a
 * note it may touch. `story` is null when the previous one stays.
 */
export async function nightPass(model: ModelProvider, a: NightInput): Promise<{ story: string | null; sorted: Consolidation }> {
  const said = mentioning(Object.fromEntries(a.lines.map((l, i) => [String(i), l.body])), a.forgotten);
  const input = { ...a, lines: a.lines.filter((_, i) => !(String(i) in said)) };
  const none: Consolidation = { merges: [], fades: [], weighs: [] };
  if (!input.lines.some((l) => l.isUser)) return { story: null, sorted: none };

  const out = await model.complete({ purpose: "night", json: true, temperature: 0.3, maxTokens: 800, messages: buildStoryPrompt(input) });
  let story = parseStory(out.text);
  const leaked = story ? mentioning({ story }, a.forgotten) : {};
  if (story && Object.keys(leaked).length) {
    const scrub = await model.complete({ purpose: "memory", json: true, temperature: 0, maxTokens: 1500, messages: buildScrubPrompt(a.userName, a.forgotten, leaked) });
    story = parseScrub(scrub.text, leaked)?.story || null;
  }

  if (!input.notes.some(free)) return { story, sorted: none };
  const sort = await model.complete({ purpose: "night", json: true, temperature: 0, maxTokens: 800, messages: buildSortPrompt({ ...input, story: story ?? a.previousStory }) });
  return { story, sorted: consolidate(parseSort(sort.text), input.notes) };
}
