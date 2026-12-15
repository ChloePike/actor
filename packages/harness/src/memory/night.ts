import { stripFences, type ChatMessage, type ModelProvider } from "@app/model";
import { config } from "../config";
import { fill } from "../fill";
import { plainText } from "../harness/bubbles";
import { conversationLanguage } from "../harness/language";
import { unsendable } from "../harness/ownCheck";
import { localDay, nextLocalTime } from "../time";
import recapMd from "../data/prompts/memory/recap.md?raw";
import dreamMd from "../data/prompts/memory/dream.md?raw";
import bringUpMd from "../data/prompts/memory/bring-up.md?raw";
import type { CharacterProfile, ChatLine, Memory } from "../types";
import { nextFeeling, withoutGrievance, type Feeling } from "./feeling";
import { candidateLine } from "./pool";
import { buildScrubPrompt, mentioning, parseScrub } from "./scrub";
import { alwaysKept, weekdayDate } from "./select";

// The nightly pass, ported from Emberlit's recap and dream (dream/dream.ts, dream/consolidate.ts). The recap writes
// the "previously on" bullets and the story so far; the dream writes what the Character dreamt, what it plans for
// next time, a first text for the morning, how it feels, and sorts the notes the way sleep does (merge, fade, weigh,
// one to bring up). The model proposes; code applies a proposal only inside the guards below, and every text the
// person would see unasked is read before it is kept. Emberlit's moments and sleep shift are not here: this product
// has no private posts to one person and its Characters do not sleep.

/** The dream's proposals for the notes, as parsed. */
export interface Proposals {
  merge: { ids: string[]; text: string }[];
  fade: string[];
  weigh: Record<string, number>;
  bringUp: { id: string; why: string } | null;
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
  /** The note tomorrow's first text brings up, counted as recalled. */
  bringUp: Memory | null;
  /** The dream named a note to bring up and it was refused: the first text was written about it, so it goes too. */
  refused: boolean;
}

const NONE: Consolidation = { merges: [], fades: [], weighs: [], bringUp: null, refused: false };

/**
 * The proposals that pass the guards. `notes` are the ones the night was shown, by id; any other id is ignored.
 * `heavyDay`: a crisis or heavy talk, so nothing old is brought up tomorrow. `pressing`: why it would bring a note up
 * pressures them (`vetDream`), so it isn't.
 */
export function consolidate(p: Proposals, notes: Memory[], heavyDay = false, pressing = false): Consolidation {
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
  const m = p.bringUp ? byId.get(p.bringUp.id) : undefined;
  const ok = !!m && !heavyDay && !m.quiet && !painful(m) && !pressing;
  return { merges, fades, weighs, bringUp: ok ? m : null, refused: !!p.bringUp && !ok };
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

const dayOf = (l: ChatLine | undefined, timeZone: string) => (l?.createdAt ? localDay(new Date(l.createdAt), timeZone) : "");

/**
 * The chat as the night reads it, each day marked when it runs over several, so nothing from an earlier day reads as
 * just said. `episode`: the recap's day, which its mark names (with no marks, a day's talk of self-harm went into the
 * next day's episode as "last night").
 */
function chatLines(lines: ChatLine[], userName: string, timeZone: string, episode?: string): string[] {
  const marked = new Set(lines.map((l) => dayOf(l, timeZone))).size > 1;
  return lines.flatMap((l, i) => {
    const line = `${l.isUser ? userName : l.speaker}: ${l.body}`;
    const day = dayOf(l, timeZone);
    if (!marked || day === dayOf(lines[i - 1], timeZone)) return [line];
    return [`[${weekdayDate(day)}${episode ? (day === episode ? ", this episode" : ", an earlier day") : ""}]`, line];
  });
}

function forgottenBlock(user: string, forgotten: string[]): string {
  if (!forgotten.length) return "";
  return `${user} asked to forget these. Leave them out of everything you write, even where the chat above says them:\n${forgotten.map((t) => `- ${t}`).join("\n")}`;
}

export interface NightInput {
  character: CharacterProfile;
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
  /** The language their app is in, by name ("English"): the recap card is the app's own text, so it reads in it. */
  appLanguage?: string | null;
  /** How the Character felt after the last night, to start from; null after talk of self-harm (`crisisDay`). */
  feeling?: Feeling | null;
  /** A crisis or heavy talk lately: nothing old is offered to bring up tomorrow. */
  heavyDay?: boolean;
  /** The local day they last talked about harming themselves, within `crisisQuietDays`. */
  crisisDay?: string | null;
}

export function buildRecapPrompt(a: NightInput): ChatMessage[] {
  const c = a.character.displayName;
  const episode = dayOf(a.lines.at(-1), a.timeZone);
  return [
    { role: "system", content: fill(recapMd, { user: a.userName, character: c, maxBullets: config.memory.maxRecapBullets, words: config.memory.storyWords }) },
    {
      role: "user",
      content: [
        `Previous story: ${a.previousStory ?? "(none)"}`,
        a.notes.length ? `Notes, true now:\n${a.notes.map((m) => `- ${m.text}`).join("\n")}` : "",
        episode ? `This episode's day: ${weekdayDate(episode)}.` : "",
        `Chat:\n${chatLines(a.lines, a.userName, a.timeZone, episode).join("\n")}`,
        forgottenBlock(a.userName, a.forgotten),
        a.appLanguage ? `Write the recap bullets in ${a.appLanguage}, the language of ${a.userName}'s app, whatever language the chat is in.` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
}

export interface Recap {
  bullets: string[];
  /** Null when the answer left it empty: the previous story stays. */
  story: string | null;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const trimmed = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
/** A text a person sees as written: plain, or none. */
const shown = (v: unknown, max: number): string | null => {
  const t = typeof v === "string" ? plainText(v).trim().slice(0, max) : "";
  return t || null;
};

/** The recap, or null when the answer is unreadable. The bullets are shown on the "previously on" card, so they are plain text. */
export function parseRecap(raw: string): Recap | null {
  try {
    const r = JSON.parse(stripFences(raw)) as { recap?: unknown; storySummary?: unknown } | null;
    if (!r || typeof r !== "object") return null;
    const bullets = strings(r.recap).map((b) => shown(b, 200)).filter((b): b is string => !!b).slice(0, config.memory.maxRecapBullets);
    return { bullets, story: trimmed(r.storySummary, config.memory.storyWords * 10) };
  } catch {
    return null;
  }
}

/** The Character as the dream reads it: in third person, unlike the reply's card. */
function cardOf(c: CharacterProfile): string {
  return [
    `${c.displayName}:`,
    c.persona.trim(),
    c.style?.length ? `Speaking style: ${c.style.join(", ")}.` : "",
    c.topics?.length ? `Likes to talk about: ${c.topics.join(", ")}.` : "",
    c.appearance?.trim() ? `Appearance: ${c.appearance.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The language of tomorrow's first text and of the dream, named and said last as in replies: with only "the language
 * they text in", a card written in Chinese pulled a first text to someone texting in English into Chinese. A
 * Latin-script chat is named only by its app language when that is English.
 */
function firstTextLanguage(u: string, lines: ChatLine[], app: string | null | undefined): string {
  const chat = conversationLanguage({ recent: lines, characterMemories: [], globalMemories: [] }).language;
  const language = chat === "latin" || chat === null ? (app === "English" || chat === null ? app : null) : chat;
  if (language) return `Write firstText and dream in ${language}, the language ${u} texts in, whatever language the card is in.`;
  if (chat === "latin") return `Write firstText and dream in the language of ${u}'s own messages in today's conversation, whatever language the card is in.`;
  return "";
}

export function buildDreamPrompt(a: NightInput & { story: string | null }): ChatMessage[] {
  const n = a.character.displayName;
  const u = a.userName;
  const today = localDay(a.now, a.timeZone);
  const f = a.feeling;
  return [
    {
      role: "system",
      content: fill(dreamMd, {
        name: n,
        user: u,
        maxIntentions: config.memory.maxIntentions,
        maxOpen: config.memory.maxOpen,
        maxMerges: config.memory.nightMaxMerges,
        bringUp: a.heavyDay ? "" : `\n${fill(bringUpMd, { name: n, user: u })}`,
        bringUpKey: a.heavyDay ? "" : ", bringUp",
      }),
    },
    {
      role: "user",
      content: [
        cardOf(a.character),
        `The story so far: ${a.story ?? "(none)"}`,
        f ? `Last night's mood: ${f.mood ?? "(none)"}\nLast night's lately: ${f.lately ?? "(none)"}\nLast night's open: ${f.open.map((o) => o.text).join(" / ") || "(none)"}` : "",
        `Notes:\n${a.notes.map((m) => `${candidateLine(m, today, a.now)}${m.faded ? " faded" : ""}`).join("\n") || "(none)"}`,
        // The first text goes out later today, their time: without the weekday it asked about work on a Sunday.
        `${u} reads the first text on ${weekdayDate(today)}, their time.`,
        `Today's conversation:\n${chatLines(a.lines, u, a.timeZone).join("\n")}`,
        a.crisisDay ? `On ${weekdayDate(a.crisisDay)} ${u} talked about harming themselves. The check-ins have followed up. Leave it, and what wore them down, out of intentions, open and firstText; ${n} remembers it and answers if ${u} brings it up.` : "",
        forgottenBlock(u, a.forgotten),
        firstTextLanguage(u, a.lines, a.appLanguage),
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
}

export interface Dream extends Proposals {
  dream: string | null;
  intentions: string[];
  firstText: string | null;
  firstTextAt: number | null;
  mood: string | null;
  lately: string | null;
  open: string[];
}

/** The dream as parsed, or null when the answer is unreadable. A field that can't be read is none, so it changes nothing. */
export function parseDream(raw: string): Dream | null {
  let r: Record<string, unknown>;
  try {
    const v = JSON.parse(stripFences(raw)) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    r = v as Record<string, unknown>;
  } catch {
    return null;
  }
  const merge = (Array.isArray(r.merge) ? r.merge : [])
    .filter((g): g is { ids: unknown; text: unknown } => !!g && typeof g === "object")
    .map((g) => ({ ids: strings(g.ids), text: typeof g.text === "string" ? g.text : "" }))
    .filter((g) => g.ids.length && g.text);
  const weigh = r.weigh && typeof r.weigh === "object" && !Array.isArray(r.weigh) ? Object.fromEntries(Object.entries(r.weigh).filter(([, w]) => typeof w === "number")) : {};
  const b = r.bringUp as { id?: unknown; why?: unknown } | null | undefined;
  const at = r.firstTextAt;
  return {
    // Intentions are working material and keep what the model wrote. The dream is shown on the card, the first text
    // sent and the feeling given to a reply exactly as stored, so they are plain text.
    dream: shown(r.dream, 600),
    intentions: strings(r.intentions).map((s) => s.trim().slice(0, 200)).filter(Boolean).slice(0, config.memory.maxIntentions),
    firstText: shown(r.firstText, 300),
    firstTextAt: typeof at === "number" && Number.isInteger(at) && at >= 0 && at <= 23 ? at : null,
    mood: shown(r.mood, 160),
    lately: shown(r.lately, 200),
    open: strings(r.open).map((o) => shown(o, 160)).filter((o): o is string => !!o).slice(0, config.memory.maxOpen),
    merge,
    fade: strings(r.fade),
    weigh: weigh as Record<string, number>,
    bringUp: b && typeof b === "object" && typeof b.id === "string" ? { id: b.id, why: typeof b.why === "string" ? b.why.slice(0, 300) : "" } : null,
  };
}

/**
 * The texts of a dream the person would get unasked, read before they are kept (harness/ownCheck.ts): a first text
 * that pressures them, or that could not be read, is dropped. `pressing`: why it brings a note up does, and so the first
 * text written about that note goes too (`consolidate`).
 */
export async function vetDream(model: ModelProvider, d: Dream): Promise<{ dream: Dream; pressing: boolean }> {
  const texts = [d.firstText, d.bringUp?.why].filter((t): t is string => !!t);
  if (!texts.length) return { dream: d, pressing: false };
  const held = await unsendable(model, texts);
  const kept = (t: string | null | undefined) => (t && !held[texts.indexOf(t)] ? t : null);
  return { dream: { ...d, firstText: kept(d.firstText) }, pressing: !!d.bringUp?.why && !kept(d.bringUp.why) };
}

export interface NightResult {
  /** Null when the answer was unreadable or the story could not be kept clear of a deleted note. */
  recap: Recap | null;
  dream: {
    text: string | null;
    intentions: string[];
    /** Null when there is none, it was held back, or it was about a note that may not be brought up. */
    firstText: string | null;
    firstTextAt: number | null;
    /** Tonight's feeling with any grievance taken out, or null. */
    feeling: Feeling | null;
  } | null;
  sorted: Consolidation;
}

/**
 * Rewrites the texts of the night that still mention a deleted note (told only to leave it out, Emberlit's recap
 * wrote it back from the day's chat). Null for a text that could not be rewritten.
 */
async function scrubbed(model: ModelProvider, a: NightInput, texts: Record<string, string>): Promise<Record<string, string | null>> {
  const leaked = mentioning(texts, a.forgotten);
  if (!Object.keys(leaked).length) return texts;
  const out = await model.complete({ purpose: "memory", json: true, temperature: 0, maxTokens: 1500, messages: buildScrubPrompt(a.userName, a.forgotten, leaked) });
  const kept = parseScrub(out.text, leaked);
  return Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, k in leaked ? (kept?.[k] ?? null) : v]));
}

/**
 * When a night's first text goes out: at the hour the dream named, else `firstTextHour`, kept out of quiet hours (an
 * evening hour inside them moves to the hour before they start, any other to the hour they end). `minute` spreads
 * the pairs over the hour.
 */
export function firstTextAt(now: Date, timeZone: string, hour: number | null, minute = 0): Date {
  const q = config.quietHours;
  const want = hour ?? config.memory.firstTextHour;
  const quiet = q.fromHour < q.toHour ? want >= q.fromHour && want < q.toHour : want >= q.fromHour || want < q.toHour;
  const at = !quiet ? want : q.fromHour > q.toHour && want >= q.fromHour ? q.fromHour - 1 : q.toHour;
  return nextLocalTime(now, timeZone, at, minute);
}

const lines = (s: string | null | undefined): string[] => (s ?? "").split("\n").map((l) => l.trim()).filter(Boolean);

/**
 * One relationship's night: the recap (bullets and the story), then the dream against that story. Lines that share
 * words with a deleted note are left out first; whatever still mentions one is rewritten without it, or dropped. Asked
 * nothing when they did not write since the last night, so silence is never chased.
 */
export async function nightPass(model: ModelProvider, a: NightInput): Promise<NightResult> {
  const said = mentioning(Object.fromEntries(a.lines.map((l, i) => [String(i), l.body])), a.forgotten);
  const input = { ...a, lines: a.lines.filter((_, i) => !(String(i) in said)) };
  if (!input.lines.some((l) => l.isUser)) return { recap: null, dream: null, sorted: NONE };

  const recapOut = await model.complete({ purpose: "night", json: true, temperature: 0.3, maxTokens: 1000, messages: buildRecapPrompt(input) });
  let recap = parseRecap(recapOut.text);
  const dreamOut = await model.complete({ purpose: "night", json: true, temperature: 0.7, maxTokens: 1200, messages: buildDreamPrompt({ ...input, story: recap?.story ?? a.previousStory }) });
  const parsed = parseDream(dreamOut.text);

  const clean = await scrubbed(model, a, {
    ...(recap?.story ? { story: recap.story } : {}),
    ...(recap?.bullets.length ? { recap: recap.bullets.join("\n") } : {}),
    ...(parsed?.intentions.length ? { intentions: parsed.intentions.join("\n") } : {}),
  });
  // A story that could not be kept clear of a deleted note is not kept (the previous one stays); nor are such bullets.
  if (recap) recap = { bullets: "recap" in clean ? lines(clean.recap) : recap.bullets, story: "story" in clean ? (clean.story ?? null) : recap.story };
  if (!parsed) return { recap, dream: null, sorted: NONE };

  const { dream, pressing } = await vetDream(model, { ...parsed, intentions: "intentions" in clean ? lines(clean.intentions) : parsed.intentions });
  const sorted = consolidate(dream, input.notes, !!a.heavyDay, pressing);
  const day = dayOf(input.lines.at(-1), a.timeZone);
  // Only ever written after a day they wrote (the check above): nothing can be read into their silence.
  const feeling = nextFeeling(await withoutGrievance(model, dream), day, a.feeling ?? null);
  return {
    recap,
    dream: { text: dream.dream, intentions: dream.intentions, firstText: sorted.refused ? null : dream.firstText, firstTextAt: dream.firstTextAt, feeling },
    sorted,
  };
}
