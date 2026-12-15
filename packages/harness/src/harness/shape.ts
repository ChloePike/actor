import { config } from "../config";
import type { ReplyContextInput } from "./context";
import { hash, ONLY_EMOJI, textCount, type ReplyLength } from "./texting";
import type { Turn } from "./turn";

// The shape a reply may take this turn (base.md "Your plan"): how many texts at most, and which of the plan's own
// things (a hook, an emoji first) it may bring. The plan decides; these only narrow it. What their text means (a
// question, a laugh, an ask for more) is the plan's to read: base.md says what each calls for, and the limits below
// name the exceptions it may take, so no word list decides it.

/** `own`: the character's own texts in the window, oldest first. */
export function replyShape(input: ReplyContextInput, t: Turn, own: string[]) {
  const { character: c } = input;
  const { offRole, lastUserText } = t;
  const free = t.mode === "normal";
  // One text where a burst would be wrong: a reply held to a line. Otherwise the most the plan may choose
  // (`textCount`). The Character's own last text is in the seed so that the same message does not always get the same number.
  const brief = offRole !== null;
  const length: ReplyLength = "normal";
  const seed = `${c.id}:${input.recent.length}:${own.at(-1) ?? ""}:${lastUserText}`;
  const texts = brief ? 1 : textCount(lastUserText, seed, length);
  const plain = t.mode === "normal" || t.mode === "banned";
  const one = t.mode === "task" || t.mode === "injection" || (plain && texts === 1);
  // There an ask for more texts wins over the dice (base.md "How you text"), so the limit names it.
  const more = plain && !brief;
  // Nothing of its own for a reply already told what to do, or outside the normal mode: on a heavy turn or a
  // written-out scene whatever it brings changes the subject (a question back and "still not done packing" turned a
  // scene into a hint).
  // Told the base rate, the plan left something to pick up in 63% of replies, and those were the ones that said their
  // text back (32% with a question, 16% with none) or closed on a saying (39% with an opinion, 17% with none). So these
  // dice are thrown here too. Where they come up "none", a text that gives nothing to answer gets one either way
  // (`ack`, base.md "hook"): the plan reads which texts those are.
  const open = free && !brief;
  const hook = open && hash(`hook:${seed}`) % 100 < config.harness.keepAlivePercent;
  const ack = open;
  // Whether this is a light moment, a question or someone low is the plan's to read (base.md "emojiFirst"); never twice running.
  const emoji = open && !ONLY_EMOJI.test(own.at(-1) ?? "");
  /** The most texts the plan may choose: 1 on a one-text turn, none named outside the plain modes. */
  const cap = one ? 1 : plain ? texts : null;
  return { brief, length, one, cap, hook, ack, emoji, more };
}

/** What a text that gives nothing to answer (an "ok", a laugh) gets: something new, never one more line on the same joke. */
const ACK = '"hook" brings the next thing yourself, never one more line on the same joke';

/** What this turn rules out of the plan, as the format line's tail: the code's guards narrow the plan, never widen it. */
// On a heavy turn "hook" being "none" alone still let replies ask two or three questions (evals, 2026-11-19).
export function planLimits(texts: number | null, hook: boolean, ack: boolean, emoji: boolean, heavy: boolean, long: boolean, delay: boolean, more = false): string {
  const unlessMore = more ? " unless they just asked you for more texts" : "";
  const limits = [
    texts === 1 ? `"texts" is 1${unlessMore}` : texts ? `"texts" is ${texts} at most${unlessMore}, fewer if one would only be padding` : "",
    // Said here, beside the hook, a laugh got one more line on the same joke half the time from the rule in base.md alone (evals, 2026-11-27).
    heavy ? '"hook" is "none" and the whole reply asks one question at most' : !hook ? `"hook" is "none"${ack ? ` unless their text gives you nothing to answer (an "ok", a laugh): then ${ACK}` : ""}` : ack ? `if their text gives you nothing to answer (an "ok", a laugh), ${ACK}` : "",
    !emoji ? '"emojiFirst" is false' : "",
  ].filter(Boolean);
  // Not offered, "form" stays out of the shape and the reply is texts.
  const form = long ? '; the plan starts with "form": "long" when they asked for or clearly invited something long, as "Your plan" says, else "texts"; with "long": "texts" 1, "hook" "none", and "bubbles" holds that one message, told to its end' : "";
  // Offered only where a wait can be more than a moment (`pacer().delay`): anywhere else the code clamps it away.
  const wait = delay ? '; the plan carries "delaySeconds", as "Your plan" says' : "";
  return (limits.length ? `; this time ${limits.join(", ")}` : "") + form + wait;
}
