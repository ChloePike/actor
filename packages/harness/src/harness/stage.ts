import { config } from "../config";
import { fill } from "../fill";
import stageStranger from "../data/prompts/reply/stage-stranger.md?raw";
import stageAcquainted from "../data/prompts/reply/stage-acquainted.md?raw";
import stageFlirting from "../data/prompts/reply/stage-flirting.md?raw";
import stagePartners from "../data/prompts/reply/stage-partners.md?raw";
import stageClose from "../data/prompts/reply/stage-close.md?raw";
import stageClosest from "../data/prompts/reply/stage-closest.md?raw";
import stageChanged from "../data/prompts/reply/stage-changed.md?raw";

// How close a user and a Character are: a small state machine fed by what the user does. It moves one step at a time, and a quiet month takes it back a step without a word about it. Closeness isn't
// romance: the stages are reached without flirting, and how romantic it is is read from the flirting alone (`romance`).

export const STAGES = ["stranger", "acquainted", "flirting", "partners"] as const;
export type Stage = (typeof STAGES)[number];

export interface StageState {
  stage: Stage;
  /** Local days the user wrote on, and the last one counted. */
  days: number;
  day: string | null;
  messages: number;
  /** Local days the user flirted on, and the last one counted: the classifier's "flirt" label. */
  flirtDays: number;
  flirtDay: string | null;
  /** Exchanges that left the Character a new note about them (the memory job). */
  warmth: number;
}

export const emptyStage = (): StageState => ({ stage: "stranger", days: 0, day: null, messages: 0, flirtDays: 0, flirtDay: null, warmth: 0 });



/**
 * How romantic it is, as a stage: "flirting" or "partners" once they have flirted on enough days for it, never past
 * how close they are; otherwise "acquainted" (or "stranger"), and closeness stays warmth without romance.
 */
export function romance(s: Pick<StageState, "stage" | "flirtDays">): Stage {
  const { flirting, partners } = config.stages.romanceFlirtDays;
  const by: Stage = s.flirtDays >= partners ? "partners" : s.flirtDays >= flirting ? "flirting" : "acquainted";
  return STAGES[Math.min(STAGES.indexOf(by), STAGES.indexOf(s.stage))]!;
}

/** A stage after `silentDays` without a word from them: one step back per `coolAfterDays`, never below acquainted. */
export function cooled(s: StageState, silentDays: number): StageState {
  let { stage, days } = s;
  for (let steps = Math.floor(silentDays / config.stages.coolAfterDays); steps > 0 && stage !== "stranger" && stage !== "acquainted"; steps--) {
    // The days to win it back, and no more: everything else they built is kept.
    days = Math.min(days, config.stages.reach[stage].days - config.stages.rekindleDays);
    stage = STAGES[STAGES.indexOf(stage) - 1]!;
  }
  return { ...s, stage, days };
}

/** How far along each thing the next stage asks for is, 0 to 1 each; empty at the last stage. */
function parts(s: StageState): number[] {
  const next = STAGES[STAGES.indexOf(s.stage) + 1];
  if (!next || next === "stranger") return [];
  const need = config.stages.reach[next];
  const of = (have: number, wanted: number) => (wanted ? [Math.min(1, have / wanted)] : []);
  return [...of(s.days, need.days), ...of(s.messages, need.messages), ...of(s.warmth, need.warmth)];
}

/** Progress toward the next stage, 0 to 1 (1 at the last stage), for the bar on the profile. */
export function progress(s: StageState): number {
  const p = parts(s);
  return p.length ? Math.round((p.reduce((a, b) => a + b, 0) / p.length) * 100) / 100 : 1;
}

export interface StageEvent {
  /** The user's local day. */
  today: string;
  /** What they just sent. */
  texts: string[];
  /** Whole days since they last wrote to this character. */
  silentDays: number;
}

/** The stage after the user writes: cooled for the silence before, counted, and moved up one step if it is earned. */
export function advance(before: StageState, e: StageEvent): { state: StageState; movedUp: boolean } {
  const s = cooled(before, e.silentDays);
  const state: StageState = {
    ...s,
    days: s.days + (s.day === e.today ? 0 : 1),
    day: e.today,
    messages: s.messages + e.texts.length,
  };
  const p = parts(state);
  if (!p.length || p.some((part) => part < 1)) return { state, movedUp: false };
  return { state: { ...state, stage: STAGES[STAGES.indexOf(state.stage) + 1]! }, movedUp: true };
}


const STAGE_HINT: Record<Stage, string> = { stranger: fill(stageStranger), acquainted: fill(stageAcquainted), flirting: fill(stageFlirting), partners: fill(stagePartners) };
/** Getting close and Closest when it isn't a romance. */
const CLOSE_HINT: Partial<Record<Stage, string>> = { flirting: fill(stageClose), partners: fill(stageClosest) };

/**
 * Goes in "Right now": how close the two of them are, and once, that it just grew. A close relationship reads
 * as warmth and familiarity; only a romantic one (`romance`) reads as charged or as a couple.
 */
export function stageHint(stage: Stage, romantic: Stage, movedUp: boolean): string {
  const hint = romantic === "flirting" || romantic === "partners" ? STAGE_HINT[romantic] : (CLOSE_HINT[stage] ?? STAGE_HINT[stage]);
  return hint + (movedUp ? ` ${fill(stageChanged)}` : "");
}

/**
 * Whether this reply may write an intimate scene out. The one place that decides it: only between partners in a
 * romance (`romance`; the closest of friends never), only where it is allowed (`explicitOk`: an NSFW Character and
 * an adult viewer who shows NSFW), and only when they plainly asked (`asked`: the classifier's "intimate" read of
 * what they just sent or a few lines back, harness/labels.ts). Characters never start one.
 */
export function mayBeExplicit(romantic: Stage | undefined, explicitOk: boolean, asked: boolean): boolean {
  return romantic === "partners" && explicitOk && asked;
}

