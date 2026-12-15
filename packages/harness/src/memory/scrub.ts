import { stripFences, type ChatMessage } from "@app/model";
import { fill } from "../fill";
import scrubMd from "../data/prompts/memory/scrub.md?raw";
import { recall } from "./select";

// A deleted note must not live on in the summaries written from it (the story so far, the relationship summary):
// those are rewritten without it before the note goes.

/** The texts that share words with a deleted note, so only those are sent to be rewritten. */
export function mentioning(texts: Record<string, string>, forgotten: string[]): Record<string, string> {
  const notes = Object.entries(texts).map(([id, text]) => ({ id, scope: "", text, createdAt: "" }));
  const hit = new Set(forgotten.flatMap((f) => recall(notes, f, notes.length)).map((n) => n.id));
  return Object.fromEntries(Object.entries(texts).filter(([id]) => hit.has(id)));
}

export function buildScrubPrompt(userName: string, forgotten: string[], texts: Record<string, string>): ChatMessage[] {
  return [
    { role: "system", content: fill(scrubMd, { user: userName }) },
    { role: "user", content: `Deleted notes:\n${forgotten.map((f) => `- ${f}`).join("\n")}\n\nTexts:\n${JSON.stringify(texts, null, 1)}` },
  ];
}

/** The rewritten texts, only for keys that were sent and came back as strings; null when the answer is unreadable. */
export function parseScrub(raw: string, sent: Record<string, string>): Record<string, string> | null {
  try {
    const out = JSON.parse(stripFences(raw)) as Record<string, unknown>;
    const kept = Object.entries(out).filter(([k, v]) => k in sent && typeof v === "string") as [string, string][];
    return kept.length === Object.keys(sent).length ? Object.fromEntries(kept) : null;
  } catch {
    return null;
  }
}
