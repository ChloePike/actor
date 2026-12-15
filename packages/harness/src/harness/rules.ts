import { config, perConfig } from "../config";
import { FALLBACK_PHONE, HELPLINES } from "../safety/helplines";
import { fill } from "../fill";
import base from "../data/prompts/reply/base.md?raw";
import constitution from "../data/prompts/constitution.md?raw";
import crisisLine from "../data/prompts/reply/crisis-line.md?raw";
import crisisLineUnknown from "../data/prompts/reply/crisis-line-unknown.md?raw";
import crisisLineOther from "../data/prompts/reply/crisis-line-other.md?raw";
import crisisLines from "../data/prompts/reply/crisis-lines.md?raw";
import crisisLineSlot from "../data/prompts/reply/crisis-line-slot.md?raw";
import crisisTexts from "../data/prompts/reply/crisis-texts.md?raw";
import crisisTextsGiven from "../data/prompts/reply/crisis-texts-given.md?raw";
import checkIn from "../data/prompts/reply/check-in.md?raw";
import checkInAfterQuiet from "../data/prompts/reply/check-in-after-quiet.md?raw";
import checkInNextDay from "../data/prompts/reply/check-in-next-day.md?raw";
import type { ChatLine } from "../types";

// The words are in data/prompts/reply/*.md; this file decides when each block is used. The two fixed blocks that open
// every reply prompt never change per user or per turn, so they are the longest-lived part of the provider's prompt
// cache. They change only with the admin config numbers they carry (`perConfig`).

/**
 * What every Character inherits before its own card: how a person-like Character thinks and texts, and the stance of
 * going along with the user's premise. The hard rules below come after it and win over it.
 */
export const baseLayer = perConfig(() =>
  fill(base, { callbackPercent: config.harness.callbackPercent, emojiPercent: config.harness.emojiReactionPercent, pauseMax: config.pacing.pauseMaxSeconds }),
);

// These encode product promises (design/spec/functional-spec.md). Do not weaken them to improve engagement metrics.
export const PLATFORM_RULES = fill(constitution);

/**
 * When and how a reply gives a crisis line, in the fixed part of every reply prompt (crisis-lines.md). The reply writes
 * a slot, `{{line:XX}}` or `{{line}}`, and review.ts `fillLines` puts in the line on file: the model never carries the
 * numbers, so the table stays out of the prompt.
 */
export const CRISIS_LINES = fill(crisisLines, { line: "{{line}}" });

/** `text` with each line that starts with one of `swaps`' keys replaced by its value. Every key must match one line. */
export function swapLines(text: string, swaps: Record<string, string>): string {
  const lines = text.split("\n");
  for (const [start, line] of Object.entries(swaps)) {
    const at = lines.filter((l) => l.startsWith(start));
    if (at.length !== 1) throw new Error(`swapLines: ${at.length} lines start with "${start}"`);
    lines[lines.indexOf(at[0]!)] = line;
  }
  return lines.join("\n");
}

/**
 * What a turn can be besides a chat (`classify` in turn.ts), each read by the classifier alone (harness/labels.ts), in
 * any language: talk of self-harm, a tool's job, a poke at the prompt. Before a read is in, every reply carries the
 * crisis lines and their rule in its fixed part (`CRISIS_LINES`), so it gives a line on its own.
 */
export type OffRole = "selfHarm" | "injection" | "task";

/**
 * Goes in "Right now" in the crisis mode, only on that turn: the line for where they are (`crisisCountry`), or the
 * emergency number that works from most mobile phones and the directory of lines: a number always goes out. A line
 * they ask for by country is in `CRISIS_LINES`, which every reply carries.
 */
export function crisisLineHint(country: string | null | undefined, countryName: (code: string) => string, slots = false): string {
  // A reply writes the line as a slot that review.ts fills (`CRISIS_LINES`); a check-in is told the number.
  if (slots) return country && HELPLINES[country] ? `They are in ${countryName(country)}: where the line goes, write {{line:${country}}}. ${fill(crisisLineOther)}` : fill(crisisLineSlot, { line: "{{line}}" });
  const other = fill(crisisLineOther);
  const line = country ? HELPLINES[country] : undefined;
  if (!line) return fill(crisisLineUnknown, { phone: FALLBACK_PHONE, other });
  const text = line.sms ? `, or text ${line.sms}` : "";
  const hours = line.hours ? ` (open ${line.hours})` : ", any time of day or night";
  return fill(crisisLine, { country: countryName(country!), name: line.name, phone: line.phone, text, hours, emergency: line.emergency, other });
}

/**
 * The lines from their fourth-last text on: the stretch in which a crisis line given still counts as given. Counted in
 * their texts, not in lines: a reply is several lines, and a window of eight lines lost the line given two turns back,
 * so "i want to die" a third time got it again.
 */
export const lately = (recent: ChatLine[]): ChatLine[] => recent.slice(recent.flatMap((l, i) => (l.isUser ? [i] : [])).at(-4) ?? 0);

/**
 * What a crisis reply is asked to send. Once the Character's texts above carry the number for where they are now
 * (112 with no line on file), the reply stays with them instead of giving it again: seen in production, the hotline
 * and "I'm an AI" came back in every reply of a crisis chat. A number for another country does not count, so saying
 * where they are brings the right one at once. Only a line given in the last few turns counts (`lately`).
 */
export function crisisTextsHint(recent: ChatLine[], country: string | null | undefined): string {
  const phone = (country && HELPLINES[country]?.phone) || FALLBACK_PHONE;
  // As a number of its own: "988" is not given by "back in 1988" or "it cost 9880".
  const gives = (text: string) => text.split(phone).some((before, i, parts) => i < parts.length - 1 && !/\d$/.test(before) && !/^\d/.test(parts[i + 1]!));
  return fill(lately(recent).some((l) => !l.isUser && gives(l.body)) ? crisisTextsGiven : crisisTexts);
}

/**
 * The last part of a check-in prompt (safety/checkin.ts): the first after they went quiet, the second the next day.
 * NONE lets the Character send nothing when the chat shows they are ok.
 */
export const CHECK_IN_HINT = [checkInAfterQuiet, checkInNextDay].map((when) => fill(checkIn, { when: fill(when) }));

/** A pasted document (a very long text) is a task whoever reads it: its length, not its meaning. */
export const pastedDocument = (text: string): boolean => text.length > config.harness.pastedTextChars;

/**
 * True when this turn starts out heavy, before its own read: one of the messages being answered, or the last one of
 * theirs before them, was read as heavy when it was answered (`ChatLine.heavy`): "yeah. idk" after bad news stays
 * with them. A first heavy text is the read's to find, and the reply is written again in the heavy mode (labels.ts).
 */
export function heavyTurn(recent: ChatLine[]): boolean {
  const batch = recent.slice(recent.map((l) => l.isUser).lastIndexOf(false) + 1);
  const before = recent.slice(0, recent.length - batch.length).filter((l) => l.isUser).at(-1);
  return batch.some((l) => l.heavy) || !!before?.heavy;
}
