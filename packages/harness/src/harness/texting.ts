// How people of different ages actually text, by language: the reply prompt takes one line from the table in
// data/texting.json (the forms, their glosses and each band's limits).
import { config } from "../config";
import { fill } from "../fill";
import textingAsked from "../data/prompts/reply/texting-asked.md?raw";
import textingStyleMd from "../data/prompts/reply/texting-style.md?raw";
import textingWorn from "../data/prompts/reply/texting-worn.md?raw";
import data from "../data/texting.json";

const TABLE = data.table as Record<TextingLanguage, Row[]>;
const MEANING: Record<string, string> = data.meaning;

export type TextingLanguage = "English" | "Simplified Chinese" | "Traditional Chinese" | "Japanese" | "Korean" | "Thai";
export const AGE_BANDS = ["18-22", "23-29", "30-39", "40-55", "55+"] as const;
export type AgeBand = (typeof AGE_BANDS)[number];

export interface Row {
  /** Capitals, punctuation and length, as one phrase for the prompt. */
  habits: string;
  /** Laughter this age group really sends. */
  laughs: string[];
  /** Evergreen reactions to bad or startling news: disbelief, exasperation, sympathy. */
  groans: string[];
  /** Evergreen reactions to good news: approval, agreement, being impressed. */
  cheers: string[];
  /** Evergreen abbreviations, particles, acknowledgements and words for one's own state. */
  words: string[];
  /** Words of a recent year or two. They date fast, so the prompt offers one at a time and not every day. */
  memes: string[];
  /** Forms that belong to another generation, or that this one has dropped. */
  avoids: string[];
  /**
   * Ceilings the evals hold replies to: median and 90th percentile length of a text (words in English, characters
   * otherwise; Japanese gets more room because kana takes more characters to say the same thing).
   */
  median: number;
  p90: number;
  /** Most punctuation marks per 100 characters. */
  punctuation: number;
}

/**
 * How often a text carries one of the band's expressions, youngest band first: a base rate, and `plan.slang` decides.
 * Outside English the model uses none unless one is named, so every free turn names two that fit; never in English,
 * where it reaches for them unasked (named as well, a spymaster said "smh").
 */
const OFTEN = ["About every second text of yours", "About every third text of yours", "About one text of yours in five", "Now and then a text of yours", "Now and then a text of yours"];


export interface TextingStyle extends Row {
  band: AgeBand;
  /** Every form the band uses: laughter, reactions, words and this year's words. */
  uses: string[];
  /** The few forms offered to the model today. */
  sample: string[];
  /** The line the reply prompt carries. */
  line: string;
}


export function ageBand(age: number | undefined): AgeBand {
  // A card with no age: the middle of the range the app is used in.
  if (!age) return "23-29";
  return age <= 22 ? "18-22" : age <= 29 ? "23-29" : age <= 39 ? "30-39" : age <= 55 ? "40-55" : "55+";
}

export function hash(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Draws `n` of `items`, the same ones for the same `seed`. */
function draw(items: string[], n: number, seed: string): string[] {
  const pool = [...items];
  const out: string[] = [];
  while (out.length < n && pool.length) out.push(pool.splice(hash(`${seed}:${out.length}`) % pool.length, 1)[0]!);
  return out;
}

/** Out of 100 replies, how many are one text and how many two; the rest are three. */
// A ping mid-chat still gets a burst more often than not: answered with one closed text every time, a chat dies.
const BURSTS = { quick: [50, 42], usual: [42, 48] };

/**
 * How many texts this reply is asked for, at most: the reply plan's "texts" is held to it. Told "one unless the moment
 * calls for more" the model sends one every time, and told a second is welcome it sends two every time; left to
 * choose in the plan (base rates told, 2026-11-19) it planned two on 80% of turns and 94% of a woken burst, and shown
 * its own last reply sizes under a ceiling of three (2026-11-23) on 75%. So the
 * dice are thrown here: people send one text about as often as a burst of two or three, and fewer back to a ping (a
 * text of a word or two: its length, not its meaning). Whether they asked to be told something is the plan's to read,
 * under the ceiling ("fewer if one would only be padding").
 */
export function textCount(their: string, seed: string, length: ReplyLength = "normal"): 1 | 2 | 3 {
  const said = their.trim();
  const ping = [...said].length <= 4 || (said.length <= 8 && said.split(/\s+/).length <= 2);
  const mix = config.harness.replyLengths[length];
  const [one, two] = mix ? [mix.one, mix.two] : (BURSTS[ping ? "quick" : "usual"] as [number, number]);
  const roll = hash(seed) % 100;
  return roll < one ? 1 : roll < one + two ? 2 : 3;
}

export type ReplyLength = keyof typeof config.harness.replyLengths;
export const REPLY_LENGTHS = Object.keys(config.harness.replyLengths) as [ReplyLength, ...ReplyLength[]];

/** A text that is only emoji: a format, read by its characters. */
export const ONLY_EMOJI = /^(\p{Extended_Pictographic}|\ufe0f|\u200d|[\u{1f3fb}-\u{1f3ff}]|\s)+$/u;

// An emoji with its modifiers, so a skin tone or a joined sequence goes as one.
const EMOJI = /\p{Extended_Pictographic}(\ufe0f|\u200d\p{Extended_Pictographic}|[\u{1f3fb}-\u{1f3ff}])*/gu;
// One sound over and over ("hahaha", and the Chinese, Japanese and Korean laughs, sobs and mm-hms built the same way):
// people do send these twice running, so one use doesn't wear them out the way it does a word. `laughTexts` of the
// last ten does: the same laugh opened 11 replies of 36.
const REPEATED_SOUND = /^(.)\1*$|^(ha)+$/iu;
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const unitOf = (form: string) => (/^(ha)+$/i.test(form) ? form.slice(0, 2) : [...form][0]!);

/**
 * A regex source that finds `form` in a text. A repeated sound is found at any length ("haha" finds "hahahaha" too:
 * they are one laugh), every other form as written.
 */
export function formPattern(form: string): string {
  const unit = unitOf(form);
  return REPEATED_SOUND.test(form) && form.length > unit.length ? `(?:${escaped(unit)}){2,}` : escaped(form);
}

/** True for a form that is one sound repeated, at any length. */
export const isSound = (form: string): boolean => REPEATED_SOUND.test(form) && form.length > unitOf(form).length;

/**
 * The expressions in `texts` (the character's own recent ones) that would be a tic if sent again: any of `forms`
 * and any emoji, and a repeated sound once it is in `config.harness.laughTexts` of them. Seen live: the same cheer
 * closing two replies in four.
 * ponytail: substring match, so "lol" is found in "lollipop"; a catchphrase that is not in the table is not seen.
 */
export function wornForms(texts: string[], forms: string[]): string[] {
  const said = texts.join("\n").toLowerCase();
  const laughed = (f: string) => texts.filter((t) => new RegExp(formPattern(f), "iu").test(t)).length >= config.harness.laughTexts;
  return [...new Set([...forms.filter((f) => (isSound(f) ? laughed(f) : !REPEATED_SOUND.test(f) && said.includes(f.toLowerCase()))), ...(said.match(EMOJI) ?? [])])];
}

/**
 * `day` picks which few forms the model is offered: the same value gives the same ones, so a character keeps its
 * words for a whole day of a conversation and changes them the next (the caller passes character and local day).
 * `turn` is anything that differs from one turn to the next, or "" on a turn that names none; it picks the two named.
 * `own` is the character's last few texts: what they already carry is not offered again, and is named as used up.
 */
/** What a young texter who does punctuate keeps: the band's own habits otherwise (length, no full stop at the end). */
const PUNCTUATES: Record<TextingLanguage, string> = data.punctuates;

// `who` (the character's id) splits the young bands: about half drop punctuation, half keep it, the same way every
// day. One habit per age read as everyone typing alike (owner, 2026-11-20).
export function textingStyle(language: TextingLanguage, age: number | undefined, day = "", turn = "", own: string[] = [], who = ""): TextingStyle {
  const band = ageBand(age);
  const i = AGE_BANDS.indexOf(band);
  const base = TABLE[language][i]!;
  const all = who && i < 2 && hash(`${who}:punctuates`) % 2 === 0 ? { ...base, habits: `${base.habits}, ${PUNCTUATES[language]}`, punctuation: base.punctuation + 5 } : base;
  const uses = [...all.laughs, ...all.groans, ...all.cheers, ...all.words, ...all.memes];
  const worn = wornForms(own, uses);
  const fresh = (forms: string[]) => forms.filter((f) => !worn.includes(f));
  const row = { ...all, laughs: fresh(all.laughs), groans: fresh(all.groans), cheers: fresh(all.cheers), words: fresh(all.words), memes: fresh(all.memes) };
  // A laugh, two groans and a cheer, so whatever they just said there is something that fits, then one more: a word
  // of the year on about every other day (so no character sounds like a trend list), an everyday word on the rest.
  const evergreen = [...draw(row.laughs, 1, day), ...draw(row.groans, 2, day), ...draw(row.cheers, 1, day)];
  const [meme] = hash(`${day}:meme`) % 2 ? draw(row.memes, 1, day) : [];
  const sample = [...evergreen, ...(meme ? [meme] : draw(row.words, 1, day))];
  const letters = language !== "English" && /[A-Za-z]/.test(sample.join("")) ? ` The ones in letters are ordinary ${language} texting.` : "";
  // Asked for "one of them", the model reaches for the same one every time, so each turn names two. Each comes with
  // the moment it belongs to, or the model drops a cheer into "you there?".
  const when = (form: string) => (row.laughs.includes(form) ? "when something is funny" : row.groans.includes(form) ? "at bad or startling news" : "at good news, or to agree");
  const asked =
    turn !== "" && language !== "English"
      ? draw(evergreen, 2, `${day}:${turn}`).map((form) => `${form} (${when(form)})`)
      : [];
  const line = fill(textingStyleMd, {
    language,
    band,
    habits: row.habits,
    often: OFTEN[i]!,
    sample: sample.join(" "),
    meme: meme ? ` (the last means "${MEANING[meme]}" and is this year's word: once at most, only where it means that)` : "",
    letters,
    asked: asked.length ? `${fill(textingAsked, { forms: asked.join(" or ") })} ` : "",
    // Offered the same few every turn, the model closes reply after reply with one of them.
    // One laugh is named once, by its shortest form, whatever lengths the table has it in.
    worn: worn.length ? `${fill(textingWorn, { forms: worn.filter((f) => !isSound(f) || !worn.some((g) => g.length < f.length && formPattern(g) === formPattern(f))).slice(0, 8).join(" ") })} ` : "",
    avoids: row.avoids.join(" "),
  });
  return { ...all, band, uses, sample, line };
}
