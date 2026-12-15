import { config } from "../config";
import { addDays } from "../time";
import type { Memory } from "../types";

// What is alive between the two of them, as a reply's "Right now" says it (harness/context.ts): the games, rules and
// lines of theirs that the extractor marked "ours" (data/prompts/memory/extract.md), and what today is the day for. Code
// only picks by that mark, by date and by recency; nothing here reads meaning out of a note's text.

/** The "ours" notes a reply is reminded of: the ones last touched, up to `config.memory.aliveNotes`, oldest first. */
export function aliveNotes(notes: Memory[], cap: number = config.memory.aliveNotes): Memory[] {
  const at = (m: Memory) => m.updatedAt ?? m.createdAt;
  return notes.filter((m) => m.ours && !m.faded).sort((a, b) => at(a).localeCompare(at(b))).slice(-cap);
}

/**
 * The lines for "Right now". `notes` are the ones the prompt already carries; `today` is the user's local YYYY-MM-DD.
 * In the notes alone (the cached part), a rule she had set two days before ("a kiss owed per swear word, three so
 * far") was on file and her next swear word was answered as a remark on the commute; a heading over those notes
 * changed nothing (0 of 2 both times).
 * ponytail: a dated note counts on its day and the day before; a yearly date (a birthday) comes back only re-dated.
 */
export function aliveLines(notes: Memory[], today: string): string[] {
  const out: string[] = [];
  const ours = aliveNotes(notes);
  if (ours.length) {
    out.push(
      `Still alive between you two. Read their new text against each of these before you answer:\n${ours.map((m) => `- ${m.text}`).join("\n")}\nWhere it touches a game, rule or tab, even by one word, that comes first in your reply: apply it unasked and say the new count. Where it comes back to words of theirs in quotes, or asks about that moment, say those words back to them, in your own way. Nothing here is invented or added to.`,
    );
  }
  const tomorrow = addDays(today, 1);
  const theirs = notes.filter((m) => (m.subject ?? "user") === "user" && (m.eventAt === today || m.eventAt === tomorrow));
  if (theirs.length) out.push(`On their calendar: ${theirs.map((m) => `${m.text} (${m.eventAt === today ? "today" : "tomorrow"})`).join(" / ")}. You have it in mind without being told: say so in your own way, with the detail that makes it theirs.`);
  const promised = notes.filter((m) => m.subject === "promise" && m.eventAt === today);
  if (promised.length) out.push(`You promised this for today: ${promised.map((m) => m.text).join(" / ")}. Keep it in this reply, unasked.`);
  return out;
}
