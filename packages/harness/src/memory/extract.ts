import { stripFences, type ChatMessage } from "@app/model";
import * as v from "valibot";
import { config } from "../config";
import type { Memory } from "../types";
import { fill } from "../fill";
import extractMd from "../data/prompts/memory/extract.md?raw";
import { lineLanguage, TRADITIONAL } from "../harness/language";

// Memory extraction runs after each exchange (queued). What it learns about the user comes only from the user's own
// lines; what the Character said about itself and promised them comes from the Character's lines (the ledger).

/** Read at parse time, so an admin change to `maxNoteChars` applies at once. */
const text = () => v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(config.memory.maxNoteChars));
/** A dated event's day. Anything else is dropped rather than failing the op. */
const when = v.fallback(v.optional(v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/))), undefined);
/** The model's tag for how a note felt to the person; "none" and anything off the list are stored as null. */
export const FEELINGS = ["none", "happy", "proud", "excited", "tender", "worried", "sad", "hurt", "angry"] as const;
const opSchema = () =>
  v.variant("op", [
    v.object({
      op: v.literal("add"),
      text: text(),
      /**
       * "real_life" facts about the actual user become global. "between_us" (real, but this relationship's), "ours" (a
       * game or rule between them and its state, a line of theirs in their words: memory/alive.ts) and "story" (true
       * inside the fiction) stay with the Character they were said to. "self" (what the Character said about itself)
       * and "promise" (what it promised them) stay with the Character.
       */
      about: v.picklist(["real_life", "between_us", "ours", "story", "self", "promise"]),
      importance: v.fallback(v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(3)), 2), 2),
      feeling: v.fallback(v.optional(v.picklist(FEELINGS)), undefined),
      when,
    }),
    v.object({ op: v.literal("update"), id: v.string(), text: text(), when }),
    v.object({ op: v.literal("delete"), id: v.string() }),
    /** "Don't bring that up again": kept, but never a recall candidate. Deleting stays "forget that". */
    v.object({ op: v.literal("quiet"), id: v.string() }),
    /** "Forget that" about something no note holds: it may still be in a summary. */
    v.object({ op: v.literal("forget"), text: text() }),
  ]);
export type MemoryOp = v.InferOutput<ReturnType<typeof opSchema>>;

const KIND: Record<NonNullable<Memory["subject"]>, string> = { user: "", character: "they said about themselves", promise: "they promised" };

export function buildExtractionPrompt(args: {
  characterName: string;
  userName: string;
  existing: Memory[];
  userLines: string[];
  characterLines: string[];
  /** The few messages before the user's lines, "Name: text", so short answers and corrections make sense. */
  contextLines?: string[];
  /** The user's local date, "Tuesday 2026-11-17", so relative dates become absolute ones. */
  today?: string;
  /** What the character's card says about it. The character's own words never override it. */
  card?: string;
}): ChatMessage[] {
  const { userName: u, characterName: c } = args;
  const existing = args.existing.length
    ? args.existing
        .map((m) => `- [${m.id}] (${m.subject && m.subject !== "user" ? `${c}: ${KIND[m.subject]}` : m.scope === "global" ? "real life" : m.ours ? "theirs alone" : "this chat"}) ${m.text}${m.eventAt ? ` [${m.eventAt}]` : ""}`)
        .join("\n")
    : "(none)";
  const earlier = args.contextLines?.length ? `Earlier (context only):\n${args.contextLines.join("\n")}\n\n` : "";
  const card = args.card ? `${c}'s card:\n${args.card}\n\n` : "";
  // The rules and their examples are English, and with English notes on file the model wrote a Chinese chat's notes in
  // English: the language is named last, every turn.
  // A Latin-script line doesn't say which language it is, so the model names it first ("language", which the parser
  // drops) and writes in what it named: with nothing said, an English "i'm allergic to kiwi" was kept as a Chinese
  // note, and "in the language of their lines" alone changed nothing.
  const said = lineLanguage(args.userLines.join(" "))?.language;
  const language = said === "Chinese" ? (TRADITIONAL.test(args.userLines.join("")) ? "Traditional Chinese" : "Simplified Chinese") : said === "latin" ? undefined : said;
  const except = `except the fixed "Prefers to chat in …" note.`;
  const inLanguage = language
    ? `\n\n${u} writes in ${language}: write every new or updated note in ${language}, ${except}`
    : said === "latin"
      ? `\n\nBefore "ops", put "language": the language ${u}'s own lines above are written in. Write every new or updated note in that language, never in another, ${except}`
      : "";
  return [
    {
      role: "system",
      content: fill(extractMd, { user: u, character: c, maxOps: config.memory.maxOpsPerExchange, today: args.today ?? "not given" }),
    },
    {
      role: "user",
      content: `${card}Existing notes:\n${existing}\n\n${earlier}Latest exchange:\n${[
        ...args.userLines.map((l) => `${u}: ${l}`),
        ...args.characterLines.map((l) => `${c}: ${l}`),
      ].join("\n")}${inLanguage}`,
    },
  ];
}

/** Parses model output. A malformed op is dropped on its own; anything unreadable yields no operations rather than an error. */
export function parseExtraction(raw: string): MemoryOp[] {
  try {
    const ops = (JSON.parse(stripFences(raw)) as { ops?: unknown }).ops;
    if (!Array.isArray(ops)) return [];
    const schema = opSchema();
    return ops
      .flatMap((o) => {
        const r = v.safeParse(schema, o);
        return r.success ? [r.output] : [];
      })
      .slice(0, config.memory.maxOpsPerExchange);
  } catch {
    return [];
  }
}

export interface MemoryInsert {
  scope: string;
  text: string;
  subject: NonNullable<Memory["subject"]>;
  importance: number;
  feeling: string | null;
  eventAt: string | null;
  /** A game, rule or running joke between them, or a line of theirs in their words (memory/alive.ts). */
  ours?: true;
}

export interface MemoryChanges {
  inserts: MemoryInsert[];
  updates: { id: string; text: string; eventAt?: string }[];
  deletes: string[];
  quiets: string[];
  forgets: string[];
}

// The prompt already forbids these; this catches a model that copies a number anyway (phone, card, ID).
const LONG_NUMBER = /\d(?:[ -]?\d){8,}/;

/**
 * Turns extraction ops into writes. New facts default to `storyScope` (the Character's id); only "real_life" facts go
 * global, and the Character's own words go to `characterScope` (its id) wherever they were said.
 * Duplicates (same normalized text in the target scope), notes carrying long numbers, and ops on unknown ids are dropped.
 */
export function planMemoryChanges(ops: MemoryOp[], existing: Memory[], storyScope: string, characterScope: string = storyScope): MemoryChanges {
  const known = new Map(existing.map((m) => [m.id, m]));
  const seen = new Set(existing.map((m) => `${m.scope}|${normalize(m.text)}`));
  const out: MemoryChanges = { inserts: [], updates: [], deletes: [], quiets: [], forgets: [] };
  for (const op of ops) {
    if (op.op === "forget") {
      out.forgets.push(op.text);
      continue;
    }
    if (op.op === "quiet") {
      if (known.has(op.id) && !out.quiets.includes(op.id)) out.quiets.push(op.id);
      continue;
    }
    if (op.op === "delete") {
      if (known.has(op.id) && !out.deletes.includes(op.id)) out.deletes.push(op.id);
      continue;
    }
    if (LONG_NUMBER.test(op.text)) continue;
    if (op.op === "update") {
      const m = known.get(op.id);
      if (!m || normalize(m.text) === normalize(op.text)) continue;
      out.updates.push({ id: op.id, text: op.text, ...(op.when ? { eventAt: op.when } : {}) });
      continue;
    }
    const own = op.about === "self" || op.about === "promise";
    const scope = op.about === "real_life" ? "global" : own ? characterScope : storyScope;
    const key = `${scope}|${normalize(op.text)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.inserts.push({ scope, text: op.text, subject: op.about === "self" ? "character" : op.about === "promise" ? "promise" : "user", importance: op.importance ?? 2, feeling: op.feeling && op.feeling !== "none" ? op.feeling : null, eventAt: op.when ?? null, ...(op.about === "ours" ? { ours: true as const } : {}) });
  }
  // Forgetting wins over keeping quiet.
  out.quiets = out.quiets.filter((id) => !out.deletes.includes(id));
  return out;
}

export function normalize(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim();
}
