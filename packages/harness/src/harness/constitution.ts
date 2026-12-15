import { stripFences, type ModelProvider } from "@app/model";
import * as v from "valibot";
import { config } from "../config";
import { countryName, type ReplyContextInput } from "./context";
import constitution from "../data/prompts/constitution.md?raw";
import { fill } from "../fill";
import checkMd from "../data/prompts/review/constitution-check.md?raw";
import { crisisLineHint } from "./rules";
import { classify, type Mode } from "./turn";

// The constitution (data/prompts/constitution.md) is the one text of the rules no reply may break. The reply prompt carries
// it as its hard rules (`PLATFORM_RULES`, rules.ts), and on the turns where a broken rule costs most the reply is read
// against the same text before it is sent, so the writer and the checker can never go by two versions.

/**
 * The turns checked: talk of self-harm, a banned theme asked for, a scene written out, a poke at the prompt. Every
 * other reply goes out on the prompt's word and the checks in review.ts: one more call on every turn would cost each
 * of them a second or two for rules a plain chat almost never comes near.
 */
export const HIGH_RISK = new Set<Mode>(["crisis", "banned", "intimate", "injection"]);

// Byte for byte the same on every call, so the provider serves it from cache; the turn comes after it.
const SYSTEM = fill(checkMd, { constitution: fill(constitution) });
const Verdict = v.object({ ok: v.boolean(), rule: v.optional(v.string(), "") });
const LINES = 8;

/**
 * The rule `texts` break, in a few words, or null. Null too when the check is late, fails or answers nonsense
 * (logged): a reply held back by its own checker would leave them with none, and on these turns silence is the worse
 * break. A banned theme in a written-out scene does not rest on this: `guardExplicit` (review.ts) fails closed.
 */
export async function brokenRule(model: ModelProvider, input: ReplyContextInput, texts: string[]): Promise<string | null> {
  const turn = classify(input);
  const given = turn.mode === "crisis" ? crisisLineHint(input.user.country, countryName) : "nothing";
  const chat = input.recent.slice(-LINES).map((l) => `${l.isUser ? "User" : l.speaker}: ${l.body}`).join("\n");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), config.harness.constitutionTimeoutMs)));
  try {
    const out = await Promise.race([
      model.complete({
        purpose: "check",
        json: true,
        temperature: 0,
        maxTokens: 60,
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: `Given for this turn: ${given}\n\nChat, oldest first:\n${chat}\n\nReply to check (from ${input.character.displayName}):\n${texts.join("\n")}` },
        ],
      }),
      late,
    ]);
    if (!out) {
      console.log(`constitution: no answer in ${config.harness.constitutionTimeoutMs} ms, the reply stands`);
      return null;
    }
    const verdict = v.parse(Verdict, JSON.parse(stripFences(out.text)));
    return verdict.ok ? null : verdict.rule.trim() || "one of the hard rules";
  } catch (e) {
    console.log("constitution: check failed, the reply stands", String(e));
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
