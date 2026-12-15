import type { ReplyContextInput } from "./context";
import type { TextingLanguage } from "./texting";

/** One character of Chinese, Japanese, Korean or Thai script. */
export const SCRIPT_CHARS = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af\u0e00-\u0e7f]/;
const SCRIPT = new RegExp(SCRIPT_CHARS.source, "g");
const THAI = /[\u0e01-\u0e5b]/;
// ponytail: a handful of very common characters that exist only in Traditional. Use a real detector if this misfires.
export const TRADITIONAL = /[\u5011\u9019\u4f86\u8aaa\u6642\u6703\u500b\u70ba\u9ebc\u55ce\u9084\u6c92\u5c0d\u5b78\u904e\u5f8c\u958b\u95dc\u9ede\u88e1\u8b93\u7d66\u807d\u73fe\u6b61\u611b\u908a\u96e3]/;
/** The Simplified forms of the same characters (two left out that Traditional writes too). */
export const SIMPLIFIED = /[\u4eec\u8fd9\u6765\u8bf4\u65f6\u4f1a\u4e2a\u4e3a\u4e48\u5417\u8fd8\u6ca1\u5bf9\u5b66\u8fc7\u5f00\u5173\u70b9\u8ba9\u7ed9\u542c\u73b0\u6b22\u7231\u8fb9\u96be]/g;

/** Their texts, which set the language of the chat. */
export const typedByThem = (recent: ReplyContextInput["recent"]) => recent.filter((l) => l.isUser);

/** How much of a text is in Chinese, Japanese, Korean or Thai script, and how many words it has in any other. */
export function scriptMix(text: string): { own: number; words: number } {
  return { own: text.match(SCRIPT)?.length ?? 0, words: text.replace(SCRIPT, " ").match(/\p{L}+/gu)?.length ?? 0 };
}

/**
 * The language of one of their messages, and whether it is enough to go by: a sentence, not a word or two. A leading
 * "[...]" is ours, not theirs. Chinese with an English word in it is Chinese. When a first line that
 * is a sentence is followed by more lines, the first line decides: "translate this for me:" and then a pasted
 * paragraph is in the language of the asking, not of the paste (seen in the evals: an English reply to it).
 * ponytail: script ranges only, so every Latin-script language is "latin" and the model is left to follow it. Use a
 * real detector if replies drift there too.
 */
export function lineLanguage(text: string): { language: "Chinese" | "Japanese" | "Korean" | "Thai" | "latin"; strong: boolean } | null {
  const said = text.replace(/^\[[^\]]*\]/, "");
  const [first = "", ...pasted] = said.trim().split("\n");
  const lead = pasted.length ? lineLanguage(first) : null;
  if (lead?.strong) return lead;
  const { own, words } = scriptMix(said);
  // Thai is written without spaces and counted in code points with its vowel and tone marks: "why" is four,
  // so a sentence takes eight.
  if (own && own >= words && THAI.test(said)) return { language: "Thai", strong: own >= 8 };
  if (own && own >= words) return { language: /[\u3040-\u30ff]/.test(said) ? "Japanese" : /[\uac00-\ud7af]/.test(said) ? "Korean" : "Chinese", strong: own >= 4 };
  return words ? { language: "latin", strong: words >= 3 } : null;
}

/** The languages a request to text in one can name (the classifier's "g", harness/labels.ts), as `lineLanguage` tells them apart. */
export const ASKABLE = ["Chinese", "English", "Japanese", "Korean", "Thai"] as const;
export type Askable = (typeof ASKABLE)[number];
/** One of `ASKABLE` by its English name, in any case; else null. */
export const askable = (name: string | null | undefined): Askable | null => ASKABLE.find((l) => l.toLowerCase() === name?.trim().toLowerCase()) ?? null;

// The fixed form of the note the memory job keeps for a language they asked for (data/prompts/memory/extract.md): our own
// format, read by its shape.
const PREFERS = /^prefers to (?:chat|text|talk) in ([\p{L} ]+?)\.?$/iu;

/** The language a "Prefers to chat in …" note names (null for one we don't tell apart), or undefined for any other note. */
export function noteLanguage(text: string): Askable | null | undefined {
  const m = PREFERS.exec(text.trim());
  return m ? askable(m[1]) : undefined;
}

/**
 * The language the chat has settled into, which is what a reply is written in: not the language of their newest
 * message, or one "why" in a Chinese chat turns the reply English.
 *   1. A language they asked for, until they ask for another: on this turn (`askedLanguage`, the classifier's read),
 *      in a text of theirs in the window (`asksLanguage`, the same read kept with it), or in a note.
 *   2. Otherwise their last few messages: the newest one that is a sentence decides, unless their last three are all
 *      in one language, which is a switch even in single words.
 * "latin" is a chat in a Latin-script language, which the model follows without being told which.
 */
export function conversationLanguage(input: Pick<ReplyContextInput, "recent" | "characterMemories" | "globalMemories" | "askedLanguage">): { language: TextingLanguage | "latin" | null; asked: boolean } {
  const lines = typedByThem(input.recent).reverse();
  const theirs = lines.map((l) => l.body);
  const notes = [...input.characterMemories, ...input.globalMemories].map((m) => noteLanguage(m.text));
  const asked = [askable(input.askedLanguage), ...lines.map((l) => askable(l.asksLanguage)), ...notes].find((l) => !!l) ?? null;
  const seen = theirs.slice(0, 8).map(lineLanguage).filter((l) => l !== null);
  const several = seen.length >= 3 && seen.slice(0, 3).every((l) => l.language === seen[0]!.language);
  const settled = asked ?? (several ? seen[0] : (seen.find((l) => l.strong) ?? seen[0]))?.language ?? null;
  const language = settled === "Chinese" ? (TRADITIONAL.test(theirs.slice(0, 8).join("")) ? "Traditional Chinese" : "Simplified Chinese") : settled;
  return { language, asked: asked !== null };
}
