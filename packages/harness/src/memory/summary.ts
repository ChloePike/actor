import { stripFences, type ChatMessage } from "@app/model";
import { config } from "../config";
import { fill } from "../fill";
import summaryMd from "../data/prompts/memory/summary.md?raw";
import type { Memory } from "../types";

// The relationship summary the reply prompt shows beside the notes. Emberlit wrote it in its nightly "dream" pass
// with much else; only the summary is kept here, rewritten every `config.memory.summaryEveryMessages` messages by
// the memory job, from the same instruction.

export function buildSummaryPrompt(args: { characterName: string; userName: string; card: string; previous: string | null; notes: Memory[]; lines: string[]; forgotten: string[] }): ChatMessage[] {
  const { characterName: n, userName: u } = args;
  return [
    { role: "system", content: fill(summaryMd, { name: n, user: u, words: config.memory.summaryWords }) },
    {
      role: "user",
      content: [
        `${n}:\n${args.card}`,
        `Previous relationship summary: ${args.previous ?? "(none)"}`,
        `Notes:\n${args.notes.map((m) => `- ${m.text}`).join("\n") || "(none)"}`,
        `Latest conversation:\n${args.lines.join("\n") || "(none)"}`,
        args.forgotten.length ? `${u} asked to forget:\n${args.forgotten.map((f) => `- ${f}`).join("\n")}` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
}

/** The new summary, or null when the answer is unreadable or empty (the previous one then stays). */
export function parseSummary(raw: string): string | null {
  try {
    const v = (JSON.parse(stripFences(raw)) as { relationshipSummary?: unknown } | null)?.relationshipSummary;
    return typeof v === "string" && v.trim() ? v.trim().slice(0, config.memory.summaryWords * 10) : null;
  } catch {
    return null;
  }
}
