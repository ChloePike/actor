import { config } from "../config";
import type { Memory } from "../types";
import { noteLine } from "./select";

// Recall candidates: code only finds them and states facts about each; the reply's model
// decides which, if any, to bring up. No score is computed and nothing is reordered past the similarity order.

/**
 * Notes for `hits` (nearest first, cosine `score`), without faded ones unless the cue is strong, up to `cap`. A hit
 * counts only for one of `notes`, the relationship's notes as the database has them now: a vector left behind by a
 * deleted note, or one of another user's that a wrong filter let through, finds no note and is dropped. Notes they
 * asked not to have brought up are never in a reply's `notes` (the reply job leaves them out), so never a candidate.
 */
export function recallPool(
  hits: { id: string; score: number }[],
  notes: Memory[],
  opts: { cap?: number; fadedMinScore?: number } = {},
): Memory[] {
  const { cap = config.memory.recallPool, fadedMinScore = config.memory.fadedMinScore } = opts;
  const byId = new Map(notes.map((m) => [m.id, m]));
  return hits
    .flatMap((h) => {
      const m = byId.get(h.id);
      return m && (!m.faded || h.score >= fadedMinScore) ? [m] : [];
    })
    .slice(0, cap);
}

/** "3 weeks ago" from `then` to `now`. */
function ago(then: string, now: Date): string {
  const days = Math.floor((now.getTime() - Date.parse(then)) / 86400_000);
  const n = (k: number, unit: string) => `${k} ${unit}${k === 1 ? "" : "s"} ago`;
  if (days < 1) return "today";
  if (days < 2) return "yesterday";
  if (days < 14) return n(days, "day");
  if (days < 60) return n(Math.floor(days / 7), "week");
  if (days < 730) return n(Math.floor(days / 30), "month");
  return n(Math.floor(days / 365), "year");
}

/** One candidate as "Right now" shows it. `today` is the user's local YYYY-MM-DD. */
export function candidateLine(m: Memory, today: string, now: Date): string {
  const times = m.recalledCount ?? 0;
  const facts = [
    `noted ${ago(m.createdAt, now)}`,
    times ? `brought up ${times === 1 ? "once" : `${times} times`}` : "never brought up",
    `weight ${m.importance ?? 2}`,
    ...(m.feeling ? [m.feeling] : []),
  ];
  return `- [${m.id}] ${noteLine(m, today)} (${facts.join(", ")})`;
}
