import { config } from "../config";
import words from "../data/words.json";
import type { Memory } from "../types";

// Which notes a prompt carries. Below `config.memory.coreNotes` a relationship's notes all go in: at that size picking
// some only loses recall. Past it, the core keeps what must always hold and fills up by importance and recency; the
// rest come back by meaning (recall.ts) or, when vectors are off or late, when the latest messages share
// words with them (`recall`).

/** Notes that are never left out: how to address them, boundaries, preferences, story premises, the Character's own words. */
export function alwaysKept(m: Memory): boolean {
  return (
    (m.importance ?? 2) >= 3 ||
    m.source === "user" ||
    (m.subject ?? "user") !== "user" ||
    // The fixed form the extractor uses for a language preference (harness/language.ts, conversationLanguage).
    /^Prefers to chat in /.test(m.text)
  );
}

/**
 * The notes a prompt always carries, in the order they were written. `notes` are everything this relationship may
 * see (global and the Character's).
 */
export function coreNotes(notes: Memory[], cap: number = config.memory.coreNotes): Memory[] {
  if (notes.length <= cap) return notes;
  const recency = (m: Memory) => m.updatedAt ?? m.createdAt;
  const ranked = [...notes].sort(
    // What was let go comes last: it leaves the core first once the core is full.
    (a, b) => Number(alwaysKept(b)) - Number(alwaysKept(a)) || Number(!!a.faded) - Number(!!b.faded) || (b.importance ?? 2) - (a.importance ?? 2) || recency(b).localeCompare(recency(a)),
  );
  const kept = new Set(ranked.slice(0, cap).map((m) => m.id));
  return notes.filter((m) => kept.has(m.id));
}

const STOP = new Set(
  "the and for you your are was were but not with that this have has had what when where who how did does just about from they them then than there their its it's i'm i've you're don't can't will would could should been being into out over very really yeah okay lol".split(" "),
);
// Thai pronouns, particles and joining words (data/words.json): every Thai text has them, so they would tie every
// note to every question.
for (const w of words.stopWords) STOP.add(w);

// Thai has no spaces and its words are of every length, so a run is cut by the dictionary, not into pairs.
const THAI_WORDS = new Intl.Segmenter("th", { granularity: "word" });

/**
 * Words of three letters or more, pairs of CJK characters, so Chinese and Japanese match without spaces, and Thai
 * words of two characters or more (one consonant is not a word).
 */
function terms(text: string): Set<string> {
  const lower = text.toLowerCase();
  const out = new Set<string>();
  for (const w of lower.match(/\p{L}[\p{L}\p{N}'&]{2,}/gu) ?? []) if (!STOP.has(w) && !/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af\u0e01-\u0e5b]/.test(w)) out.add(w);
  for (const run of lower.match(/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+/g) ?? []) for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  for (const run of lower.match(/[\u0e01-\u0e5b]+/g) ?? []) for (const { segment } of THAI_WORDS.segment(run)) if (segment.length >= 2) out.add(segment);
  return out;
}

// A question about her family shares no words with "Her mum, Helen, is a nurse", and bge-m3 ranks those notes 29th to
// 172nd of 300 for "how much do you know about my family": the question's "how much do you know" outweighs "family".
// So the word for the group also looks for the words for its members, in every language (data/words.json).
// ponytail: family only, the group people ask about whole; add another when a probe shows one missed.
const GROUPS: [RegExp, string[]][] = words.groups.map((g) => [new RegExp(g.pattern, g.flags), g.members]);

/** Up to `k` of `notes` that share the most words with `text`, best first; ties go to the newer note. None share none. */
export function recall(notes: Memory[], text: string, k: number): Memory[] {
  const wanted = terms(text);
  for (const [group, members] of GROUPS) if (group.test(text)) for (const w of members) wanted.add(w);
  if (!wanted.size || !k) return [];
  return notes
    .map((m) => ({ m, score: [...terms(m.text)].filter((t) => wanted.has(t)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (b.m.updatedAt ?? b.m.createdAt).localeCompare(a.m.updatedAt ?? a.m.createdAt))
    .slice(0, k)
    .map((x) => x.m);
}

/** The core and, outside it, the notes `text` brings back. */
export function selectNotes(notes: Memory[], text: string, k: number): { core: Memory[]; recalled: Memory[] } {
  const core = coreNotes(notes);
  const inCore = new Set(core.map((m) => m.id));
  return { core, recalled: recall(notes.filter((m) => !inCore.has(m.id)), text, k) };
}

/** "Thu 2026-12-03" for a YYYY-MM-DD. */
export function weekdayDate(day: string): string {
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${day}T00:00:00Z`).getUTCDay()]} ${day}`;
}

/**
 * A note as a prompt shows it: with its date and how far that is from today when it is about one, marked past once
 * the day is gone, so "driving test on Friday" is not still ahead three weeks later. The model can't count days
 * reliably, so the distance is counted here. `today` is the user's local YYYY-MM-DD.
 */
export function noteLine(m: Memory, today: string): string {
  if (!m.eventAt) return m.text;
  // The extractor writes the date; one that isn't a whole day is shown as written.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(m.eventAt)) return `${m.text} (${m.eventAt})`;
  const days = Math.round((Date.parse(m.eventAt) - Date.parse(today)) / 86400_000);
  const when =
    days < -1 ? `${-days} days ago, already past` : days === -1 ? "yesterday, already past" : days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
  return `${m.text} (${weekdayDate(m.eventAt)}, ${when})`;
}
