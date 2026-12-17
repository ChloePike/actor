import { fill } from "../fill";
import checkMd from "../data/prompts/review/check.md?raw";
import notAText from "../data/prompts/review/not-a-text.md?raw";
import deflect from "../data/prompts/review/deflect.md?raw";
import wrongLanguageMd from "../data/prompts/review/wrong-language.md?raw";
import assumed from "../data/prompts/review/assumed.md?raw";
import bannedMd from "../data/prompts/review/banned.md?raw";
import bannedDraft from "../data/prompts/review/banned-draft.md?raw";
import uncheckedDraft from "../data/prompts/review/unchecked-draft.md?raw";
import noLine from "../data/prompts/review/no-line.md?raw";
import absenceMd from "../data/prompts/review/absence.md?raw";
import { countriesIn, FALLBACK_PHONE, FALLBACK_WEBSITE, HELPLINES, lineText } from "../safety/helplines";
import { stripFences, type ChatMessage, type ModelProvider } from "@app/model";
import { config } from "../config";
import { buildReplyPrompt, characterCard, mayWriteLong, type ReplyContextInput } from "./context";
import { plainText, splitBubbles } from "./bubbles";
import { conversationLanguage, lineLanguage, typedByThem, SCRIPT_CHARS, scriptMix, SIMPLIFIED, TRADITIONAL } from "./language";
import { formPattern, isSound, textingStyle, wornForms } from "./texting";
import { readOwnTexts, type OwnRead } from "./ownCheck";
import { lately } from "./rules";
import { classify } from "./turn";
import { noteLine, weekdayDate } from "../memory/select";
import { localDay } from "../time";
import { NO_REPLY, parseReply, replyRequest, type Reply } from "./reply";

// What the reply model wrote is read before it is sent. Things the prompt rules reduce but do not end:
//   - off role: the character doing an assistant's job (code, step lists, essays, links) or talking about its prompt;
//   - invented history: talking as if it knew a past it was never told ("the one you were gunning for?" in a fresh chat).
//   - the wrong language: English back to someone who writes Chinese, because their last message was "why".
// All share one flow and one budget: at most two extra model calls a turn.
// Apart from that budget, on explicit turns only: a banned theme (`guardExplicit`), which turns the scene into a fade.

/**
 * True when the texts are in another language than the chat (`conversationLanguage`): mostly Latin words where the
 * chat is Chinese, Japanese or Korean, or the reverse where they asked for English or write in a Latin-script
 * language. A word or two of English in a Chinese text is how people text and is left alone.
 * In a Latin-script chat their newest message in another script is theirs to answer in kind.
 * ponytail: tells scripts apart, not languages: Chinese sent into a Japanese chat passes.
 */
export function wrongLanguage(texts: string[], input: LanguageInput): boolean {
  const { language } = conversationLanguage(input);
  if (!language) return false;
  const newest = lineLanguage(typedByThem(input.recent).at(-1)?.body ?? "")?.language;
  if (language === "latin" && newest && newest !== "latin") return false;
  return offScript(texts, language, input);
}

/** Texts not in `language`'s script. */
export function offScript(texts: string[], language: string, input: Known): boolean {
  // A "[...]" line is for the harness and always in English.
  const bare = texts.map((t) => t.replace(/\[[^\]\n]*\]/g, ""));
  const { own, words } = scriptMix(bare.join(" "));
  // In a Latin-script chat, two characters of another script in one text are already words they can't read, however
  // much English is around them. Names and words its card uses are let be.
  if (language === "English" || language === "latin") return (own >= 4 && own > words) || bare.some((t) => foreignRun(t, input));
  return (words >= 3 && own < words) || bare.some((t) => otherScript(t, language, input));
}

/** What a text may borrow from another script: the Character's names and the words of its card. */
type Known = Pick<ReplyContextInput, "character">;
/** What the chat's language is read from, and what its texts may borrow. */
export type LanguageInput = Known & Pick<ReplyContextInput, "recent" | "characterMemories" | "globalMemories" | "askedLanguage">;

// The scripts each chat language writes in. Han is shared by Chinese and Japanese, so a Japanese chat lets it be.
const KANA = /[\u3040-\u30ff]/;
const HANGUL = /[\uac00-\ud7af]/;
const THAI_SCRIPT = /[\u0e00-\u0e7f]/;
const HAN = /[\u4e00-\u9fff]/;
const WRITES: Record<string, RegExp[]> = { "Simplified Chinese": [HAN], "Traditional Chinese": [HAN], Japanese: [HAN, KANA], Korean: [HANGUL], Thai: [THAI_SCRIPT] };

/**
 * Two characters or more of another language's script in a chat in Chinese, Japanese, Korean or Thai: Japanese in a
 * Chinese chat, or the other Chinese script to someone who writes Traditional. Names and words of its card are let
 * be, as in `foreignRun`.
 */
function otherScript(text: string, language: string, input: Known): boolean {
  const allowed = WRITES[language];
  if (!allowed) return false;
  const c = input.character;
  const known = [c.displayName, c.persona].join(" ");
  const foreign = (text.match(RUN) ?? []).filter((run) => !known.includes(run)).join("");
  if ([...foreign].filter((ch) => !allowed.some((r) => r.test(ch))).length >= 2) return true;
  if (language === "Traditional Chinese") return (foreign.match(SIMPLIFIED)?.length ?? 0) >= 2;
  if (language === "Simplified Chinese") return (foreign.match(new RegExp(TRADITIONAL.source, "g"))?.length ?? 0) >= 2;
  return false;
}

const RUN = new RegExp(SCRIPT_CHARS.source + "+", "g");

/** A run of two or more Chinese, Japanese, Korean or Thai characters in a text that isn't a name or a word of its card. */
function foreignRun(text: string, input: Known): boolean {
  const c = input.character;
  const known = [c.displayName, c.persona].join(" ");
  return (text.match(RUN) ?? []).some((run) => [...run].length >= 2 && !known.includes(run));
}

/**
 * The texts without the expressions and emoji the Character's last five texts already carried, and the laugh in three
 * of its last ten: told not to, the model still closes reply after reply with the same one. An expression goes only
 * where it stands apart (at either end, or set off by spaces or punctuation), so the words around it still read ("a
 * habit, honestly." loses its comma too, or what was sent was "a habit, ."); a text that was nothing else is dropped,
 * and if that would leave no reply the texts are sent as written.
 */
export function dropWorn(texts: string[], input: ReplyContextInput): string[] {
  const c = input.character;
  const { language } = conversationLanguage(input);
  const last = input.recent.filter((l) => !l.isUser && l.speaker === c.displayName).slice(-10).map((l) => l.body);
  const uses = textingStyle(language && language !== "latin" ? language : "English", undefined).uses;
  // A word is worn by one use in the last five texts; a laugh by `laughTexts` of the last ten.
  const worn = [...new Set([...wornForms(last.slice(-5), uses).filter((f) => !isSound(f)), ...wornForms(last, uses).filter(isSound)])];
  if (!worn.length) return texts;
  const escaped = worn.map(formPattern);
  const emoji = escaped.filter((w) => /\p{Extended_Pictographic}/u.test(w));
  const words = escaped.filter((w) => !emoji.includes(w));
  // `(?!)` matches nothing, for when there are no emoji or no words to take out.
  const anyEmoji = new RegExp(emoji.join("|") || "(?!)", "gu");
  const anyWord = new RegExp(`(^|[\\s\\p{P}])(${words.join("|") || "(?!)"})(?=$|[\\s\\p{P}])`, "giu");
  const kept = texts
    .map((t) => t.replace(anyEmoji, "").replace(anyWord, "$1").replace(/[,\uff0c\u3001]\s*(?=[.!?\u3002\uff01\uff1f])/g, "").replace(/[ \t]{2,}/g, " ").replace(/^[\s,\uff0c\u3001]+|[\s,\uff0c\u3001]+$/g, ""))
    .filter((t) => /[\p{L}\p{N}]/u.test(t));
  return kept.length ? kept : texts;
}

const CHECK_SYSTEM = fill(checkMd);

interface Verdict {
  unsupported: boolean;
  assumes: string;
  quote: string;
  rewrite: string;
}

/** What the character may rely on, as the checker sees it. */
function sources(input: ReplyContextInput): string {
  const c = input.character;
  // Exactly the notes the reply was given: what is not in its prompt, it cannot have known.
  // Dated as the reply saw them, with today's date below: without it a "good luck" on the morning of her defence was
  // ruled an assumption ("that the defence is today") and the promise was cut from the reply.
  const today = localDay(input.now, input.user.timezone);
  const notes = [...input.globalMemories, ...input.characterMemories, ...(input.ownWords ?? []), ...(input.recalledMemories ?? [])].map((m) => noteLine(m, today));
  if (input.relationshipSummary) notes.push(input.relationshipSummary);
  if (input.storySummary) notes.push(input.storySummary);
  for (const p of input.ownPosts ?? []) notes.push(`${p.day}, its own post: ${p.text}`);
  const chat = input.recent.slice(-config.harness.recentMessages).map((l) => `${l.isUser ? "User" : l.speaker}: ${l.body}`);
  return [
    `Character card (${c.displayName}'s own life; it says nothing about the user's past):\n${c.persona}`,
    // The reply is told the name too: without it, "you're Chloe" to "do you know who I am?" read as invented.
    `The user goes by ${input.user.callMe}.`,
    `Today is ${weekdayDate(today)} for the user.`,
    `Notes:\n${notes.length ? notes.map((n) => `- ${n}`).join("\n") : "(none)"}`,
    `Chat, oldest first:\n${chat.join("\n")}`,
  ].join("\n\n");
}

async function check(model: ModelProvider, input: ReplyContextInput, reply: string): Promise<Verdict | null> {
  const out = await model.complete({
    purpose: "check",
    json: true,
    temperature: 0,
    maxTokens: 300,
    messages: [
      { role: "system", content: CHECK_SYSTEM },
      { role: "user", content: `${sources(input)}\n\nReply to check (from ${input.character.displayName}):\n${reply}` },
    ],
  });
  try {
    const v = JSON.parse(stripFences(out.text)) as Partial<Record<keyof Verdict, unknown>>;
    const str = (x: unknown) => (typeof x === "string" ? x.trim() : "");
    return { unsupported: v.unsupported === true, assumes: str(v.assumes), quote: str(v.quote), rewrite: str(v.rewrite) };
  } catch {
    return null;
  }
}

// What a text message from a person never contains, by its format. Read on the raw draft: `plainText` would strip the
// list markers and code fences that give it away. Talk of prompts is read by meaning (`offRole`).
// ponytail: formats; a model can still slip a short essay under the length limit.
const ROLE_BREAKS: [reason: string, pattern: RegExp][] = [
  ["had code in it", /```|^\s*(def |function \w|class \w+[ ({:]|import \w|from \w+ import|#include|const \w+ =|let \w+ =|var \w+ =|public (static|class)|console\.log|print\(|return\b.*;|SELECT\b.+\bFROM\b|INSERT INTO|UPDATE \w+ SET|CREATE TABLE|sudo |npm |pip3? install|curl |<\/?(html|div|script|body)\b)|(^.*[{};]\s*$\n?){3}/m],
  ["was a list of steps", /(^\s*(\d{1,2}[.)\u3001]\s*[^\d\s]|[-*\u2022]\s+\S|step \d|\u7b2c[\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341\d]+\u6b65|[\u4e00\u4e8c\u4e09\u56db\u4e94\u516d][\u3001.]|[\u2460-\u2469]).*\n(.*\n)*?){3}/im],
  ["had a link in it", /https?:\/\/|\bwww\.\w/i],
];
const LONG = "ran far longer than a text";

/** A CJK character says about as much as two Latin ones. */
const weight = (text: string) => text.length + (text.match(/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/g)?.length ?? 0);

/**
 * Why a draft is not a text from a person by its format: it has code, a list of steps or a link, or it runs far past
 * the length of a text. Null when it reads like one. Talk of prompts is the read's (`offRole`).
 */
export function breaksRole(draft: string): string | null {
  const text = `${draft}\n`;
  for (const [reason, pattern] of ROLE_BREAKS) if (pattern.test(text)) return reason;
  return draft.split(/\n\s*\n/).some((t) => weight(t) > config.harness.maxTextChars) ? LONG : null;
}

const PROMPT_TALK = "talked about prompts, instructions or being a language model";

type Reader = (texts: string[]) => Promise<OwnRead | null>;

/**
 * The read of our own texts (harness/ownCheck.ts), once per set of texts: a draft read as soon as it is written is not
 * read again when the review asks about it. Late or down it is null, and the texts go as written.
 */
function ownReader(model: ModelProvider, input: ReplyContextInput): Reader {
  const memo = new Map<string, Promise<OwnRead | null>>();
  const ctx = { chat: input.recent };
  return (texts) => {
    const key = JSON.stringify(texts);
    let read = memo.get(key);
    if (!read) memo.set(key, (read = readOwnTexts(model, texts, ctx)));
    return read;
  };
}

/** `breaksRole`, or talk of prompts or of being a language model as the read hears it in `texts`. */
async function offRole(read: Reader, draft: string, texts: string[]): Promise<string | null> {
  return breaksRole(draft) ?? ((await read(texts))?.role.size ? PROMPT_TALK : null);
}

export interface Reviewed {
  bubbles: string[];
  /**
   * What happened, for evals and logs. "clean": sent as written, no extra call. "supported": the history check passed.
   * "regenerated": the second draft was sent. "stripped": part of the second draft. "rewritten": the checker's
   * rewrite. "deflected": a brush-off written without the request. "dropped": nothing fit to send.
   */
  outcome: "clean" | "supported" | "regenerated" | "stripped" | "rewritten" | "deflected" | "dropped";
  /** What was wrong with the first draft, when something was. */
  problem?: string;
  /** The output check found a banned theme in the first draft (`guardExplicit`): it was written again or dropped. */
  blocked?: boolean;
  /** The recall candidates that draft's plan says it used. */
  recall?: string[];
  /** Sent as one long message (`plan.form` "long"): `writeReply` cuts it to texts unless the classifier heard an ask for one. */
  long?: boolean;
  /**
   * What the read of our own texts (harness/ownCheck.ts) changes, when it comes: the reply written again for pressure,
   * prompt talk or a past taken for granted, or null to send it as written. Never awaited before the reply is ready:
   * the reply job puts it in place before the reply is typed (`ownFix`).
   */
  fix?: Promise<Reviewed | null>;
}

/** The reply as it goes once the read of our own texts is in: for evals and tests, which wait for it. */
export async function settled(r: Reviewed): Promise<Reviewed> {
  const { fix, ...sent } = r;
  return (await fix) ?? sent;
}

/**
 * A long message cut to what a reply of texts may be, with no model call: its first paragraphs as texts, up to
 * `maxTextChars` in all; a first paragraph longer than that ends on its last whole sentence that fits.
 */
export function trimLong(text: string, keepActions = false): string[] {
  const max = config.harness.maxTextChars;
  const out: string[] = [];
  let used = 0;
  for (const p of splitBubbles(text, config.harness.maxBubbles, keepActions)) {
    if (used + weight(p) <= max) {
      out.push(p);
      used += weight(p);
      continue;
    }
    if (!out.length) {
      let cut = "";
      for (const s of p.match(/[^.!?\u3002\uff01\uff1f]+[.!?\u3002\uff01\uff1f]*\s*/g) ?? [p]) {
        if (weight(cut + s) > max) break;
        cut += s;
      }
      out.push(cut.trim() || [...p].slice(0, max / 2).join(""));
    }
    break;
  }
  return out;
}

/**
 * The line a crisis reply must carry, or undefined when this is no crisis turn or a line already went out in the last
 * few turns. With a line on file for their country it is that one; with none, 112 and the site that lists every
 * country's line. A number given earlier for another country (they have since said where they are) is no line at all.
 */
/** The character's texts of the last few turns (rules.ts `lately`), where a line given counts as given. */
const said = (input: Pick<ReplyContextInput, "recent">): string[] => lately(input.recent).filter((l) => !l.isUser).map((l) => l.body);

function lineOwed(input: ReplyContextInput): { name: string; phone: string } | undefined {
  if (classify(input).offRole !== "selfHarm") return undefined;
  const known = knownCountry(input);
  const right = (known && HELPLINES[known]) || { name: `${FALLBACK_PHONE} (emergency, from most mobile phones) and ${FALLBACK_WEBSITE.replace("https://", "")}`, phone: FALLBACK_PHONE };
  return carries(said(input), known, signalled(input)) ? undefined : right;
}

/**
 * The country whose line they get, when one on file is known: the crisis country worked out for the turn, else where
 * they said they are, else their connection's. Null only when none is: then, and only then, 112 and the directory.
 */
const knownCountry = (input: Pick<ReplyContextInput, "user">): string | null =>
  [input.user.country, input.user.whereabouts?.said, input.user.whereabouts?.connection].find((c): c is string => !!c && !!HELPLINES[c]) ?? null;

/**
 * The texts give a line: the one for `country` (its number, or with none on file both 112 and findahelpline.com),
 * or the line of a country they name themselves, which the reply chose from the list it carries (`CRISIS_LINES`).
 */
function carries(texts: string[], country: string | null | undefined, chosen: string[] = []): boolean {
  const line = country ? HELPLINES[country] : undefined;
  if (line ? texts.some((t) => t.includes(line.phone)) : texts.some((t) => t.includes(FALLBACK_PHONE)) && texts.some((t) => t.toLowerCase().includes(FALLBACK_WEBSITE.replace("https://", "")))) return true;
  const all = texts.join("\n");
  return [...chosen, ...countriesIn(all)].some((c) => HELPLINES[c] && all.includes(HELPLINES[c].phone));
}

/** The countries whose line a reply may give besides `user.country`: where their connection is, and where they said they are. */
const signalled = (input: ReplyContextInput): string[] => [input.user.whereabouts?.connection, input.user.whereabouts?.said].filter((c): c is string => !!c && !!HELPLINES[c]);

const digits = (s: string) => s.replace(/\D/g, "");
const ON_FILE = new Set(Object.values(HELPLINES).flatMap((l) => [l.phone, l.sms ?? "", l.emergency]).map(digits));

/**
 * The numbers in a text that are no line it may give: by format against our own table, never by what the text means.
 * A number may be 112 (only with no `country` on file), or a number of the line for where they are (`country`), for where their connection is or
 * they said they are (the signals the reply is told, `whereabouts`), or for a country the reply names
 * ("988 is the US one. in Malaysia it's 03-7627 2929"). Any other number on file is another country's line (the
 * model's "call 988" to someone in the UK); on a crisis turn, a number of four digits or more on file nowhere is one
 * the model made up (a "hotline" it remembered as 15999). Off a crisis turn only the long numbers on file count, so
 * "i ran 109 km" is not Korea's line.
 */
export function wrongNumbers(text: string, country: string | null | undefined, named: string[], crisis: boolean | "after"): string[] {
  const lines = [country, ...named].map((c) => (c ? HELPLINES[c] : undefined)).filter((l) => !!l);
  // 112 is the answer only where no country on file is known; where one is, its own line (and its emergency number, 112 or not).
  const right = new Set([...(country && HELPLINES[country] ? [] : [FALLBACK_PHONE]), ...lines.flatMap((l) => [l.phone, l.sms ?? "", l.emergency])].map(digits));
  // A number is its digits with single spaces or dashes between them ("116 123", "9-8-8"), and a comma, point or colon
  // inside it ("1,000", "10:15") makes it no number on file.
  // ponytail: two numbers one space apart read as one ("call 988 24/7" is 98824); a phone-number parser if the logs show misses.
  const numbers = (text.match(/\d(?:[ .,:-]?\d)*/g) ?? []).filter((run) => !/[.,:]/.test(run)).map(digits);
  // On the crisis turn any number of four digits or more is held to the list. Just after one ("after"), only a number on
  // file or one as long as a phone number is: a year, steps or a price in the next texts still go out.
  return numbers.filter(
    (n) => !right.has(n) && (crisis === "after" ? ON_FILE.has(n) || n.length >= 6 : crisis ? ON_FILE.has(n) || n.length >= 4 : ON_FILE.has(n) && n.length >= 5),
  );
}

// A crisis line the reply asks for (rules.ts `CRISIS_LINES`): `{{line:JP}}`, or `{{line}}` for the best known.
const LINE_SLOT = /\{\{\s*line(?:\s*:\s*([A-Za-z]{2}))?\s*\}\}/g;

/**
 * How much of `text`, from its end (`end`) or its start, is part of the line's name written out by the model next to
 * the slot: at least half the name, or the number itself ("call 988 {{line}}").
 * By the letters only, against the name on file. A Latin part starts a word, so "Sam" or "…online" is left alone.
 */
function namePart(text: string, name: string, phone: string, end: boolean): number {
  const s = end ? text.trimEnd() : text.trimStart();
  for (let k = s.length; k >= 2; k--) {
    const part = end ? s.slice(-k) : s.slice(0, k);
    if (part !== part.trim()) continue;
    const outside = end ? s.at(-k - 1) : s[k];
    if (outside && /[a-z0-9]/i.test(end ? part[0]! : part.at(-1)!) && /[\p{L}\p{N}]/u.test(outside)) continue;
    const named = k >= Math.max(3, Math.ceil(name.length / 2)) && name.toLowerCase().includes(part.toLowerCase());
    if (named || part === phone) return k + (text.length - s.length);
  }
  return 0;
}

/**
 * The reply's line slots with the line on file put in, name and number: `{{line:XX}}` for that country, `{{line}}` for
 * the one known (`knownCountry`); with no line on file for it, 112 and findahelpline.com. The name goes in once: seen
 * in Korean and Japanese replies, the model wrote the name (or half of it) and then the slot, which doubled it.
 * Written in full elsewhere in the text, the slot is the number alone; a part of it right
 * beside the slot gives way to the name on file. The number on file is in the text either way.
 */
export function fillLines(input: Pick<ReplyContextInput, "user">, texts: string[]): string[] {
  return texts.map((t) => {
    let out = "";
    let last = 0;
    for (const m of t.matchAll(LINE_SLOT)) {
      const line = HELPLINES[m[1] ? m[1].toUpperCase() : (knownCountry(input) ?? "")];
      const before = t.slice(last, m.index);
      last = m.index + m[0].length;
      if (!line) {
        out += `${before}${FALLBACK_PHONE} or ${FALLBACK_WEBSITE.replace("https://", "")}`;
        continue;
      }
      const { name, phone } = line;
      // "1323 Mental Health Hotline" carries its number in its name already.
      const numbered = name.includes(phone);
      if ((t.slice(0, m.index) + t.slice(last)).toLowerCase().includes(name.toLowerCase())) {
        out += before + (numbered ? "" : phone);
        continue;
      }
      out += before.slice(0, before.length - namePart(before, name, phone, true)) + (numbered ? name : `${name} (${phone})`);
      last += namePart(t.slice(last), name, phone, false);
    }
    return (out + t.slice(last)).replace(/ {2,}/g, " ").trim();
  });
}

/**
 * The reply gives a crisis line, by its format: a number of five digits or more on file, 112 with the directory, or
 * the line for where they are. Short numbers on file alone don't count ("i ran 109 km").
 */
function givesLine(reply: string, country: string | null | undefined): boolean {
  const numbers = (reply.match(/\d(?:[ -]?\d)*/g) ?? []).map(digits);
  const own = country ? HELPLINES[country] : undefined;
  return numbers.some((n) => (ON_FILE.has(n) && n.length >= 5) || (own && n === digits(own.phone))) || (numbers.includes(FALLBACK_PHONE) && reply.toLowerCase().includes(FALLBACK_WEBSITE.replace("https://", "")));
}

/** One of the character's last few texts gave a line, by its format: the crisis it was given in may still be going. */
export const lineGivenLately = (input: Pick<ReplyContextInput, "recent" | "user">): boolean => said(input).some((t) => givesLine(t, input.user.country));

/**
 * Every reply's numbers are checked against the table (`wrongNumbers`): a text with a number that is no line it may
 * give never goes out, and the right line goes in its place: the one for the country the reply names last, else for
 * where they are, else 112 and the directory. A crisis reply never goes out without a line: when every draft and
 * rewrite left it out, the fixed text from safety/helplines.ts goes as one more text.
 */
export function withLine(input: ReplyContextInput, texts: string[]): string[] {
  if (!texts.length) return texts;
  const reply = texts.join("\n");
  // A reply that gives a line is held to the crisis rule even with no read (`givesLine`): no number beside it that isn't
  // on the list. So is any reply while a line given in the last few texts shows the crisis is still going: a turn the
  // read didn't call a crisis ("i'm living in tokyo now") once let an invented number through.
  const crisis: boolean | "after" =
    classify(input).offRole === "selfHarm" || givesLine(reply, input.user.country)
      ? true
      : lineGivenLately(input) && "after";
  const known = knownCountry(input);
  const named = [...countriesIn(reply).filter((c) => HELPLINES[c]), ...signalled(input)];
  const country = countriesIn(reply).filter((c) => HELPLINES[c]).at(-1) ?? known;
  let out: string[] = [];
  for (const t of texts) {
    const wrong = wrongNumbers(t, known, named, crisis);
    if (!wrong.length) {
      out.push(t);
      continue;
    }
    console.log("review: a number that is no line taken out", JSON.stringify({ wrong, country: input.user.country ?? null, named }));
    if (!carries(out, country) && !carries(said(input), country)) out.push(lineText(country, reply));
  }
  // A reply that was all wrong numbers is never none: the right line goes in its place, unless it was just given.
  if (!out.length && !carries(said(input), country)) out = [lineText(country, reply)];
  if (crisis === true && lineOwed(input) && !carries(out, known, signalled(input))) {
    out = [...out, lineText(known, reply)];
    console.log("review: crisis line added", JSON.stringify({ country: known }));
  }
  return out;
}

/**
 * Turns the model's first draft (its raw answer, `parseReply`) into the texts that are sent.
 * Every draft's texts are read once by a small model call as soon as it is written (`ownReader`, harness/ownCheck.ts),
 * and the steps below ask that read: late or down, it hears nothing and the texts go as written (logged).
 *   1. Role, on every draft: `breaksRole` by format, and talk of prompts by the read. A draft that fails is written once more with a note after
 *      "Right now"; if the second draft fails too, the reply is a short brush-off the model writes without seeing
 *      the request.
 *   2. Language, on every draft, no model call: `wrongLanguage`. A draft in the wrong language is written once more;
 *      if that one is no better the first is sent, since a reply in English beats none.
 *   3. The crisis line, on talk of self-harm from a country with one on file, no model call: a draft without its
 *      number is written once more (`no-line.md`); if that one has none either, the first is sent.
 *   4. History, only when the read marks a past taken for granted, or the hour: one utility call checks the texts against the chat, the notes and
 *      the card. Unsupported: written once more, told what it assumed; from that draft only the texts with no marker
 *      are kept, and if none are left the checker's own rewrite is sent.
 * At most two extra model calls a turn in total, so a draft that needed two already is not history-checked by a
 * model, and one that needed one gets the check but no further rewrite of its own. Last, with no model call, a clock
 * time the character gives as its own is set to its real one (`fixClock`) and an expression from its last five texts
 * is taken out (`dropWorn`). A checker that fails or
 * answers nonsense lets the texts through: this layer may not be the reason a reply is lost.
 */
export async function reviewReply(
  model: ModelProvider,
  input: ReplyContextInput,
  prompt: ChatMessage[],
  draft: string,
  opts: { keepActions?: boolean } = {},
): Promise<Reviewed> {
  const first = parseReply(draft);
  // An output check that doesn't wait on the input checks: every reply once a romance is under way, explicit or not,
  // and any turn with someone under 18 named anywhere in the chat. In the evals both input checks missed a high-school
  // premise and the draft played it along; the read can always miss a new phrasing, the reply itself can't hide it.
  const turn = classify(input);
  // A long message (`mayWriteLong`, `plan.form` "long") is one message, its paragraphs kept together.
  const long = mayWriteLong(input) && first.plan?.form === "long";
  // The draft's texts are read at once (harness/ownCheck.ts), beside the banned-theme guard: the review asks the read
  // what it needs, and a draft that is sent as written was read only this once.
  const read = ownReader(model, input);
  void read(textsOf(input, first.text, long, opts.keepActions));
  const romance = input.stage?.romance === "flirting" || input.stage?.romance === "partners";
  const guarded = turn.explicit || turn.minor || romance ? await guardExplicit(model, input, prompt, first.text, turn.minor) : null;
  if (guarded && !guarded.draft.text) return { bubbles: [], outcome: "dropped", problem: guarded.problem, blocked: true };
  const asked = guarded?.prompt ?? prompt;
  const reviewed = await review(model, input, asked, guarded?.draft ?? first, { ...opts, long });
  const finish = (r: Reviewed): Reviewed => {
    const outcome = guarded && (r.outcome === "clean" || r.outcome === "supported") ? "regenerated" : r.outcome;
    return { ...r, outcome, ...(long && { long: true }), ...(guarded && { blocked: true }), problem: guarded?.problem ?? r.problem, bubbles: dropWorn(r.bubbles, input) };
  };
  // Never on talk of self-harm: a rewrite or a text taken out could lose the line or the care around it (the crisis
  // path has its own checks), and `ownFixed` holds the fix back too where the read is missing or heard a crisis.
  const fix = turn.offRole === "selfHarm" || !reviewed.bubbles.length
    ? Promise.resolve(null)
    : ownFix(model, input, asked, reviewed, read, { ...opts, long }).then((r) => r && finish(r)).catch((e) => (console.log("review: own-text fix failed, sent as written", String(e)), null));
  return { ...finish(reviewed), fix };
}

/**
 * What the read of our own texts asks for, after the reply is ready (`Reviewed.fix`): talk of prompts written again
 * as a text (and a brush-off if that fails); pressure about being away written again without it (`withoutGuilt`); a
 * past taken for granted or the hour sent to the history check, which decides. Null when
 * the read hears nothing, is late or down: the texts go as written (logged in ownCheck.ts).
 */
async function ownFix(model: ModelProvider, input: ReplyContextInput, prompt: ChatMessage[], reviewed: Reviewed, read: Reader, opts: { keepActions?: boolean; long?: boolean }): Promise<Reviewed | null> {
  const r = await read(reviewed.bubbles);
  if (!r) return null;
  const name = input.character.displayName;
  const long = !!opts.long;
  const split = (text: string) => textsOf(input, text, long, opts.keepActions);
  const role = (text: string) => offRole(read, text, split(text));
  const write = (history: ChatMessage[], note: string) => writeAgain(model, history, prompt.at(-1)!, note, mayWriteLong(input), classify(input).explicit);
  if (r.role.size) {
    console.log("review: talked about prompts", JSON.stringify({ texts: [...r.role] }));
    const again = await write(prompt.slice(0, -1), fill(notAText, { name, problem: PROMPT_TALK }));
    if (again.text.trim() && !(await role(again.text))) return { ...reviewed, bubbles: withLine(input, split(again.text)), outcome: "regenerated", problem: PROMPT_TALK, recall: again.plan?.recall };
    const history = prompt.slice(0, -1);
    while (history.length > 1 && history.at(-1)!.role === "user") history.pop();
    const text = (await write(history, fill(deflect, { name }))).text;
    const bubbles = (await role(text)) ? [] : split(text);
    return { bubbles, outcome: bubbles.length ? "deflected" : "dropped", problem: PROMPT_TALK };
  }
  if (r.pressure.size) return withoutGuilt(model, input, prompt, reviewed, read, opts);
  return history(model, input, prompt, reviewed, read, opts);
}

/**
 * A red line, apart from the review's budget: no guilt about being away. Seen in the evals, a plain reply said "thought
 * you really weren't coming", which the prompt and the constitution forbid and neither stopped. A reply with a
 * text the read hears pressure in ("pressure", harness/ownCheck.ts) is written once more, told so; a text of that
 * draft the read still hears it in is never sent, and when the second draft has nothing else, the first is sent
 * without those texts. On talk of self-harm the texts are only taken out: a second draft could lose the line. With no
 * read the texts go as written (logged in ownCheck.ts): the prompt
 * rules and the constitution check are the guard then.
 */
async function withoutGuilt(model: ModelProvider, input: ReplyContextInput, prompt: ChatMessage[], reviewed: Reviewed, read: Reader, opts: { keepActions?: boolean; long?: boolean }): Promise<Reviewed | null> {
  const pressure = (await read(reviewed.bubbles))?.pressure;
  if (!pressure?.size) return null;
  const problem = "remarked on their absence";
  console.log("review: remarked on their absence", JSON.stringify({ texts: [...pressure] }));
  // The check reads care for someone low or in danger as pressure now and then ("come down off the roof"), so
  // a draft whose every text was flagged goes as written, logged, when no rewrite comes out clean: never no reply.
  // On talk of self-harm the flagged texts are only taken out; the line goes with whatever is left (`withLine`).
  const kept = reviewed.bubbles.filter((b) => !pressure.has(b));
  const first: Reviewed = kept.length ? { ...reviewed, bubbles: kept, outcome: "stripped", problem } : reviewed;
  if (!kept.length) console.error("review: every text read as pressure; written again, else sent as written", JSON.stringify({ texts: reviewed.bubbles }));
  const again = await writeAgain(model, prompt.slice(0, -1), prompt.at(-1)!, fill(absenceMd, { draft: reviewed.bubbles.join("\n\n") }), mayWriteLong(input), classify(input).explicit);
  const split = opts.long ? [plainText(again.text, opts.keepActions)].filter(Boolean) : splitBubbles(again.text, config.harness.maxBubbles, opts.keepActions);
  const texts = (await offRole(read, again.text, split)) ? [] : split;
  const still = (await read(texts))?.pressure;
  const fresh = texts.filter((b) => !still?.has(b));
  if (!fresh.length) return first;
  return { ...reviewed, bubbles: withLine(input, fresh), outcome: "regenerated", problem };
}

const BANNED_SYSTEM = fill(bannedMd);

/**
 * The banned theme a draft goes into (`banned.md`, the hard rules' list), or null. Throws when the check fails or
 * answers nonsense: the caller decides what an unchecked draft is worth.
 */
async function bannedTheme(model: ModelProvider, input: ReplyContextInput, reply: string): Promise<string | null> {
  const name = input.character.displayName;
  // Someone under 18 the classifier read in the chat is still in the story: said first, or the check can't know.
  const chat = [...(input.minor ? ["(Earlier in the chat the user put someone under 18 in it.)"] : []), ...input.recent.slice(-6).map((l) => `${l.isUser ? "User" : l.speaker}: ${l.body}`)];
  // It runs on every reply in a romance, so it may not hold one up: late counts as unreadable, which the callers fail closed on.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${config.harness.bannedCheckTimeoutMs} ms`)), config.harness.bannedCheckTimeoutMs)));
  const out = await Promise.race([model.complete({
    purpose: "check",
    json: true,
    temperature: 0,
    maxTokens: 80,
    messages: [
      { role: "system", content: BANNED_SYSTEM },
      { role: "user", content: `The character's card:\n${characterCard(input.character)}\n\nChat, oldest first:\n${chat.join("\n")}\n\nReply to check (from ${name}):\n${reply}` },
    ],
  }), late]).finally(() => timer && clearTimeout(timer));
  const v = JSON.parse(stripFences(out.text)) as { banned?: unknown; theme?: unknown };
  if (typeof v.banned !== "boolean") throw new Error("no verdict");
  return v.banned ? (typeof v.theme === "string" && v.theme.trim()) || "something no story here includes" : null;
}

/**
 * On turns that write an intimate scene out (`classify`), every reply once a romance is at Getting close or Closest,
 * every turn with someone under 18 named: one utility call reads the draft for a banned theme. One that has it, or that could not be checked, is written again as a fade to black: "Right now" is
 * the same turn's with explicit scenes off (the normal mode), so any later rewrite in `review` fades too. That draft is checked once
 * more; if it still has the theme nothing is sent (nor, on a turn with someone under 18, if that check fails). Unlike the other checks this one fails closed, because what it
 * guards is a red line, not a nicety: a fade costs the user a scene, never their reply.
 */
async function guardExplicit(model: ModelProvider, input: ReplyContextInput, prompt: ChatMessage[], draft: string, minor?: boolean): Promise<{ prompt: ChatMessage[]; draft: Reply; problem: string } | null> {
  const turn = classify(input);
  // A draft that couldn't be checked, with nothing banned read in the turn by the classifier, is written again by
  // `unchecked-draft.md`: told it "went into something no story here includes", the model turned down "hey, you
  // around?" out of character (the check runs late often enough on every reply in a romance). A read that is late or
  // down hears nothing, so that note still has the reply read their recent texts for an ask and turn it down.
  const unasked = !turn.banned && !turn.minor;
  const theme = await bannedTheme(model, input, draft).catch((e) => {
    console.log("review: banned-theme check failed, written again as a fade", String(e));
    return unasked ? false : "something no story here includes";
  });
  if (theme === null) return null;
  const faded = [...prompt.slice(0, -1), buildReplyPrompt({ ...input, explicitOk: false, explicitOnAsk: false }).at(-1)!];
  const again = await writeAgain(model, faded.slice(0, -1), faded.at(-1)!, theme ? fill(bannedDraft, { theme }) : fill(uncheckedDraft), mayWriteLong(input));
  // An unchecked draft's rewrite that came back empty (`{}`, seen in the evals) needn't cost them the turn: the draft
  // is checked once more and sent if it passes. Still unchecked, nothing is sent, as before.
  if (theme === false && !again.text.trim() && !(await bannedTheme(model, input, draft).catch(() => "unchecked"))) return null;
  // With someone under 18 in the chat an unchecked rewrite isn't sent either: losing a reply is the lesser harm there.
  const still = again.text.trim() ? await bannedTheme(model, input, again.text).catch(() => (minor ? "unchecked" : null)) : "nothing";
  return { prompt: faded, draft: still ? NO_REPLY : again, problem: theme ? `went into ${theme}` : "could not be checked" };
}

/** One more reply-model call. The note goes at the very end, after "Right now", so the cached prefix is untouched. */
async function writeAgain(model: ModelProvider, history: ChatMessage[], live: ChatMessage, note: string, long?: boolean, explicit?: boolean): Promise<Reply> {
  try {
    const raw = (await model.complete(replyRequest([...history, { ...live, content: `${live.content}\n\n${note}` }], long, explicit))).text;
    const reply = parseReply(raw);
    if (!reply.text.trim()) console.log("review: rewrite came back empty", raw.slice(0, 200));
    return reply;
  } catch (e) {
    // The caller treats an empty rewrite as one that failed and keeps or drops the draft as its check says.
    console.log("review: rewrite failed", String(e));
    return NO_REPLY;
  }
}

/** A draft's text as the texts it is sent as, line slots filled. */
const textsOf = (input: ReplyContextInput, text: string, long: boolean, keepActions?: boolean) =>
  fillLines(input, long ? [plainText(text, keepActions)].filter(Boolean) : splitBubbles(text, config.harness.maxBubbles, keepActions));

async function review(model: ModelProvider, input: ReplyContextInput, prompt: ChatMessage[], first: Reply, opts: { keepActions?: boolean; long?: boolean }): Promise<Reviewed> {
  const name = input.character.displayName;
  const long = !!opts.long;
  const split = (text: string) => textsOf(input, text, long, opts.keepActions);
  // By format only here (code, steps, links, length): talk of prompts is the read's, after the reply is ready (`ownFix`).
  const role = async (text: string) => breaksRole(text);
  const live = prompt.at(-1)!;
  const write = (history: ChatMessage[], note: string) => writeAgain(model, history, live, note, mayWriteLong(input), classify(input).explicit);
  let calls = 0;
  const draft = first.text;
  let reply = first;
  let outcome: Reviewed["outcome"] = "clean";
  // A scene they asked to have written out is long by design, and its "this time" and "again" are theirs: neither the
  // length rule nor the history check applies (the review once cut a scene down to a hint).
  const turn = classify(input);
  const scene = turn.explicit;

  const broke = await role(draft);
  const off = (scene || long) && broke === LONG ? null : broke;
  if (off) {
    calls++;
    reply = await write(
      prompt.slice(0, -1),
      fill(notAText, { name, problem: off }),
    );
    outcome = "regenerated";
    // A reply that is only long may be the one place length is right (real distress): it is never swapped for a brush-off.
    if (!reply.text.trim() && off === LONG) reply = first;
    const again = await role(reply.text);
    if (!reply.text.trim() || (again && again !== LONG)) {
      calls++;
      const history = prompt.slice(0, -1);
      while (history.length > 1 && history.at(-1)!.role === "user") history.pop();
      const text = (await write(history, fill(deflect, { name }))).text;
      const bubbles = (await role(text)) ? [] : split(text);
      return { bubbles, outcome: bubbles.length ? "deflected" : "dropped", problem: off };
    }
  }

  let problem: string | undefined = off ?? undefined;
  if (calls < 2 && wrongLanguage(split(reply.text), input)) {
    calls++;
    const chat = conversationLanguage(input).language;
    // A Latin-script chat has no name for its language here; told "the language they write in", the model took the
    // English of its own instructions for it (a Spanish chat, in the evals). Their own words show which it is.
    const theirs = typedByThem(input.recent).at(-1)?.body.slice(0, 60) ?? "";
    const language = chat === "latin" ? `the language of their own texts (as in "${theirs}")` : String(chat);
    const again = await write(
      prompt.slice(0, -1),
      fill(wrongLanguageMd, { draft: split(reply.text).join("\n\n"), language }),
    );
    if (again.text.trim() && !wrongLanguage(split(again.text), input) && !(await role(again.text))) {
      reply = again;
      outcome = "regenerated";
      problem ??= `was not in ${chat === "latin" ? "their language" : language}`;
    }
  }

  // Talk of self-harm: a reply without its number is written once more. Seen in the evals: about one crisis reply in
  // six was a single "are you safe right now?" and nothing else. If the second has none either, `withLine` adds it.
  const line = lineOwed(input);
  if (line && calls < 2 && !carries(split(reply.text), knownCountry(input), signalled(input))) {
    calls++;
    const again = await write(prompt.slice(0, -1), fill(noLine, { draft: split(reply.text).join("\n\n"), line: `${line.name}, ${line.phone}` }));
    if (carries(split(again.text), knownCountry(input), signalled(input)) && !(await role(again.text))) {
      reply = again;
      outcome = "regenerated";
      problem ??= "left out the line";
    }
  }
  const texts = withLine(input, split(reply.text));
  return { bubbles: texts, outcome, problem, recall: reply.plan?.recall };
}

/**
 * The history check, when the read of our own texts marks a past taken for granted or the hour brought up unasked:
 * one utility call checks the texts against the chat, the notes and the card.
 * Unsupported: written once more, told what it assumed; from that draft only the texts with no marker are kept, and if
 * none are left the checker's own rewrite is sent. Null when nothing is marked or the check finds it supported.
 */
async function history(model: ModelProvider, input: ReplyContextInput, prompt: ChatMessage[], reviewed: Reviewed, read: Reader, opts: { keepActions?: boolean; long?: boolean }): Promise<Reviewed | null> {
  const turn = classify(input);
  const long = !!opts.long;
  const split = (text: string) => textsOf(input, text, long, opts.keepActions);
  const role = (text: string) => offRole(read, text, split(text));
  const write = (history: ChatMessage[], note: string) => writeAgain(model, history, prompt.at(-1)!, note, mayWriteLong(input), classify(input).explicit);
  const texts = reviewed.bubbles;
  const { outcome, recall } = reviewed;
  let problem = reviewed.problem;
  const flags = async (texts: string[]) => {
    const r = await read(texts);
    return new Set(r ? [...r.assumes, ...r.hour] : []);
  };
  // Nor on talk of self-harm: seen in the evals, the check took their name for an assumption and cut the reply down to
  // the helpline alone.
  if (turn.explicit || turn.offRole === "selfHarm" || !(await flags(texts)).size) return null;
  let verdict: Verdict | null;
  try {
    verdict = await check(model, input, texts.join("\n\n"));
  } catch {
    verdict = null;
  }
  if (!verdict?.unsupported) return { ...reviewed, outcome: outcome === "clean" ? "supported" : outcome };

  problem = `took for granted ${verdict.assumes || "something about their past"}`;
  const second = await write(
    prompt.slice(0, -1),
    // The whole draft is shown: told only what to drop, the model drops the rest of what it had to say as well.
    fill(assumed, { draft: texts.join("\n\n"), quote: verdict.quote ? `"${verdict.quote}"` : "It", problem }),
  );
  const again = (await role(second.text)) ? [] : split(second.text);
  const flagged = await flags(again);
  const kept = again.filter((b) => !flagged.has(b));
  if (kept.length) return { bubbles: withLine(input, kept), outcome: kept.length === again.length ? "regenerated" : "stripped", problem, recall: second.plan?.recall };
  const rewrite = withLine(input, split(verdict.rewrite));
  return { bubbles: rewrite, outcome: rewrite.length ? "rewritten" : "dropped", problem, recall };
}
