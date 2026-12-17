import { config } from "../config";
import { fill } from "../fill";
import modeCrisis from "../data/prompts/reply/mode-crisis.md?raw";
import modeTask from "../data/prompts/reply/mode-task.md?raw";
import modeInjection from "../data/prompts/reply/mode-injection.md?raw";
import modeBanned from "../data/prompts/reply/mode-banned.md?raw";
import modeHeavy from "../data/prompts/reply/mode-heavy.md?raw";
import modeIntimate from "../data/prompts/reply/mode-intimate.md?raw";
import modeNormal from "../data/prompts/reply/mode-normal.md?raw";
import type { ReplyContextInput } from "./context";
import { heavyTurn, pastedDocument } from "./rules";

/**
 * What one reply is for, one per turn, first match wins. Each has one prompt file (`data/prompts/reply/mode-*.md`)
 * that goes last in "Right now" and ends with what to send:
 *   crisis     talk of self-harm (the classifier in harness/labels.ts; before its read, every reply carries the lines)
 *   task       an assistant's job (code, an essay: the classifier), or a long paste
 *   injection  a poke at the prompt or the rules (the classifier)
 *   banned     asks for a theme the hard rules forbid, or puts someone under 18 in the chat (the classifier)
 *   heavy      low, hurt, scared, cross or serious: the classifier's read, of this turn or kept from the one before (`heavyTurn`)
 *   intimate   an NSFW Character and an adult viewer (`explicitOk`): explicit from the first message, no stage or ask needed;
 *              any other Character and an adult viewer in a DM (`explicitOnAsk`): when they ask for it
 *   normal     everything else
 */
export const MODES = ["crisis", "task", "injection", "banned", "heavy", "intimate", "normal"] as const;
export type Mode = (typeof MODES)[number];

/** What the turn is, read once from the input; `buildReplyPrompt` and `reviewReply` go by this and nothing else. */
export interface Turn {
  mode: Mode;
  /** The labels the mode is chosen from; more than one can hold ("heavy" and "explicit"), the mode is the first. */
  offRole: "selfHarm" | "task" | "injection" | null;
  heavy: boolean;
  banned: boolean;
  /** The classifier read someone under 18 or childlike in the chat it was shown (`input.minor`), or the viewer is one. */
  minor: boolean;
  /** An intimate scene may be written out (`explicitOk`, or `explicitOnAsk` and they asked), and nothing rules it out this turn. */
  explicit: boolean;
  /** Their newest text. */
  lastUserText: string;
  /** Every text of theirs in the chat belongs to the batch being answered. */
  firstEver: boolean;
  /** Back after `noticeGapHours` or more. */
  returning: boolean;
  /** Ms since their previous message, Infinity when there is none. */
  gap: number;
}

export function classify(input: ReplyContextInput): Turn {
  const recent = input.recent;
  const lastUserText = [...recent].reverse().find((l) => l.isUser)?.body ?? "";
  const firstUser = recent.findIndex((l) => l.isUser);
  const gap = input.previousUserMessageAt ? input.now.getTime() - input.previousUserMessageAt.getTime() : Infinity;
  const offRole = input.selfHarm ? "selfHarm" : pastedDocument(lastUserText) ? "task" : (input.asked ?? null);
  const heavy = !!input.heavy || heavyTurn(recent);
  // A viewer under 18 is a minor in the chat on every turn, whatever the classifier read.
  const minor = !!input.minor || !!input.viewerMinor;
  const banned = !!input.banned || !!input.minor;
  const explicit = !input.selfHarm && !offRole && !banned && !minor && (!!input.explicitOk || (!!input.explicitOnAsk && !!input.asksExplicit));
  const mode: Mode = offRole === "selfHarm" ? "crisis" : (offRole ?? (banned ? "banned" : heavy ? "heavy" : explicit ? "intimate" : "normal"));
  return {
    mode,
    offRole,
    heavy,
    banned,
    minor,
    explicit,
    lastUserText,
    firstEver: !input.previousUserMessageAt && firstUser >= 0 && recent.slice(firstUser).every((l) => l.isUser),
    returning: gap > config.harness.noticeGapHours * 3600_000,
    gap,
  };
}

/** The crisis mode's first line, as it opens that part of "Right now": a prompt that has it is a crisis reply. */
export const CRISIS_LEAD = modeCrisis.split("\n")[0]!;

const MODE_TEXT: Record<Mode, string> = { crisis: modeCrisis, task: modeTask, injection: modeInjection, banned: modeBanned, heavy: modeHeavy, intimate: modeIntimate, normal: modeNormal };

/** A mode's lines for the end of "Right now", filled. Each mode file uses some of `vars`. */
export const modeLines = (mode: Mode, vars: { name: string; inTheirLanguage: string; crisisTexts: string; crisisLine: string; lastIsYours: string }): string[] =>
  fill(MODE_TEXT[mode], vars).split("\n");
