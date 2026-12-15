import { config } from "../config";

/**
 * Removes Markdown and keeps the words, because a phone message has no formatting and the chat shows the raw text.
 * `keepActions` leaves *asterisk actions* alone, for chats where the user writes them too.
 */
export function plainText(text: string, keepActions = false): string {
  let out = text
    .replace(/^[ \t]*```[^\n]*$\n?/gm, "")
    .replace(/^[ \t]*\|?[ \t:|-]*-{3,}[ \t:|-]*$\n?/gm, "")
    .replace(/^[ \t]*([-*_][ \t]*){3,}$\n?/gm, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*>[ \t]?/gm, "")
    .replace(/^[ \t]*(?:[-+•]|\d{1,2}[.)])[ \t]+/gm, "")
    .replace(/^[ \t]*\*[ \t]+/gm, "")
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_, row: string) => row.split("|").map((cell) => cell.trim()).join(" "))
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/`([^`\n]*)`/g, "$1")
    .replace(/~~([^~\n]+)~~/g, "$1")
    .replace(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, "$2");
  if (!keepActions) out = out.replace(/\*(?=\S)([^*\n]*?\S)\*/g, "$1");
  return out.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Splits a model reply into separate texts (blank-line separated): plain text, trimmed and capped. */
export function splitBubbles(text: string, max: number = config.harness.maxBubbles, keepActions = false): string[] {
  const parts = plainText(text, keepActions)
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= max) return parts;
  return [...parts.slice(0, max - 1), parts.slice(max - 1).join("\n")];
}
