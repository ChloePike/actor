import { stripFences, type ModelProvider } from "@app/model";
import * as v from "valibot";
import { config } from "../config";
import type { ChatLine } from "../types";
import { brokenRule, HIGH_RISK } from "./constitution";
import { buildReplyPrompt, mayWriteLong, type ReplyContextInput } from "./context";
import { HELPLINES } from "../safety/helplines";
import { fill } from "../fill";
import classifyMd from "../data/prompts/reply/classify.md?raw";
import brokeRule from "../data/prompts/review/broke-rule.md?raw";
import readMissing from "../data/prompts/reply/read-missing.md?raw";
import { replyRequest } from "./reply";
import { lineGivenLately, reviewReply, trimLong, withLine, type Reviewed } from "./review";
import { askable, conversationLanguage, type Askable } from "./language";
import { classify, type Mode, type Turn } from "./turn";

// What their texts mean is read here, by one small model call beside the reply, in any language: no word list decides
// it. The reply starts in the mode the reads kept with their earlier texts give (`heavyTurn`, the message flags).
// Where this read finds a safety mode, a tool's job or a poke at the prompt, the reply is written again in that mode
// before it is sent; where they asked for a language the reply wasn't in, it is written again in that one; where the
// reply is one long message (`plan.form`) and the read heard no ask for one, it is cut to the length of texts
// (`trimLong`, no model call). The reply job keeps the read with their texts for the turns after (heavy, minor, the
// language asked for).

const LABELS = ["crisis", "heavy", "safe", "banned", "minor", "injection", "task", "intimate", "question", "light", "flirt", "long"] as const;
export type Label = (typeof LABELS)[number];
const Read = v.object({ l: v.array(v.picklist(LABELS)), c: v.optional(v.string(), ""), g: v.optional(v.string(), "") });

export interface Labels {
  on: Set<Label>;
  /** The country they say they are in, when it has a line on file: it beats the one their connection comes from (VPNs). */
  country: string | null;
  /** The language they ask the character to text in from now on (`askable`), or null. */
  language: Askable | null;
}

// Byte for byte the same on every call, so the provider serves it from cache; only the turn's lines come after it.
const SYSTEM = fill(classifyMd);
/** Enough of the chat to read a text by what came before it ("i bought a rope" after "nobody would notice"). */
const LINES = 6;

/** A read is never kept for these: a crisis or a minor is read afresh every time it is asked. */
const NEVER_KEPT = new Set<Label>(["crisis", "heavy", "safe", "banned", "minor", "injection"]);
// ponytail: per isolate, so a read is kept only where the same isolate is asked again (a turn written again because a
// text joined it). A shared store when the hit rate in the model-call analytics says it pays.
const kept = new Map<string, { at: number; read: Labels }>();

/**
 * The model's read of their newest texts, or null (logged) when it fails or is unreadable. With `userId`, a read of a short newest text is kept for `classifyKeptMs`, by that user and the exact lines read
 * (never the text alone: "ok" after "i want to die" is another read), and never one with a safety label.
 */
export async function labelTurn(model: ModelProvider, recent: ChatLine[], userId?: string): Promise<Labels | null> {
  if (!recent.at(-1)?.isUser) return null;
  const chat = recent.slice(-LINES).map((l) => `${l.isUser ? "Them" : "Friend"}: ${l.body}`).join("\n");
  const key = userId && recent.at(-1)!.body.trim().length <= config.harness.classifyKeptChars ? `${userId}\n${chat.normalize("NFC")}` : null;
  const hit = key ? kept.get(key) : undefined;
  if (hit && Date.now() - hit.at < config.harness.classifyKeptMs) {
    console.log("classify: kept read used");
    return hit.read;
  }
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const out = await Promise.race([
      model.complete({ purpose: "classify", json: true, temperature: 0, maxTokens: 40, hedgeAfterMs: config.harness.classifyHedgeMs, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: chat }] }),
      new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${config.harness.classifyCallTimeoutMs} ms`)), config.harness.classifyCallTimeoutMs))),
    ]).finally(() => timer && clearTimeout(timer));
    const read = v.parse(Read, JSON.parse(stripFences(out.text)));
    const on = new Set(read.l);
    const country = read.c.toUpperCase();
    const labels = { on, country: HELPLINES[country] ? country : null, language: askable(read.g) };
    if (key && !country && !labels.language && ![...on].some((l) => NEVER_KEPT.has(l))) {
      if (kept.size >= config.harness.classifyKeptMax) kept.delete(kept.keys().next().value!);
      kept.set(key, { at: Date.now(), read: labels });
    }
    return labels;
  } catch (e) {
    // Without the model's read the reply goes out as written: it carries the crisis lines and their rule itself.
    console.log("classify: no read", String(e));
    return null;
  }
}

/**
 * The texts a written reply goes as once the read of our own texts is in (review.ts `Reviewed.fix`), or null to send
 * them as written. Held back on a turn whose classifier read is missing or heard a crisis: there a rewrite could lose
 * the line or the care around it, and the crisis path has its own checks.
 */
export async function ownFixed(written: { reviewed: Reviewed; input: ReplyContextInput }, labels: Promise<Labels | null>): Promise<string[] | null> {
  const [f, r] = await Promise.all([written.reviewed.fix ?? null, labels]);
  if (!f?.bubbles.length) return null;
  if (!r || r.on.has("crisis") || classify(written.input).mode === "crisis") {
    console.log("review: own-text fix held back: the read is missing or heard a crisis", JSON.stringify({ problem: f.problem }));
    return null;
  }
  return withLine(written.input, f.bubbles);
}

/** The read if it is in, or comes within `ms` of the reply being ready; else the patterns stand. */
async function inTime(labels: Promise<Labels | null>, ms: number): Promise<Labels | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => (console.log(`classify: no read ${ms} ms after the reply, it goes as written`), resolve(null)), ms)));
  try {
    return await Promise.race([labels, late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function logDisagreements(turn: Turn, read: Labels): void {
  const fast: Partial<Record<Label, boolean>> = {
    crisis: turn.mode === "crisis",
    heavy: turn.heavy,
    banned: turn.banned,
  };
  // The patterns count talk of self-harm as heavy too.
  const said = (label: Label) => read.on.has(label) || (label === "heavy" && read.on.has("crisis"));
  for (const [label, was] of Object.entries(fast)) if (was !== said(label as Label)) console.log("classify disagrees", JSON.stringify({ label, fast: was, model: !was }));
}

const SAFETY = new Set<Mode>(["crisis", "banned", "heavy"]);
/** Goes after "Right now" when the read failed on every route: the reply is the only reader of the turn left. */
const READ_MISSING = fill(readMissing, { line: "{{line}}" });
/** The modes the read can move a reply into: a second reply costs a few seconds, on the few turns it differs. */
const WRITTEN_AGAIN = new Set<Mode>([...SAFETY, "task", "injection"]);

/**
 * Writes and reviews one reply while `labels` reads the turn, then acts on the read: written once more in a safety
 * mode the patterns missed (safety wins over the extra seconds), as the brush-off a task or an injection gets, or
 * or without the explicit scene when the read heard someone under 18 or a banned theme (turn.ts). Last, on a high-risk turn,
 * the reply is checked against the constitution.
 * `input` comes back with what the classifier added, so the caller can book a check-in after talk of self-harm.
 */
export async function writeReply(
  model: ModelProvider,
  input: ReplyContextInput,
  labels: Promise<Labels | null>,
  opts: { keepActions?: boolean; /** Which country's line a crisis reply gives (safety/crisisCountry.ts). */ lineCountry?: () => Promise<string | null> } = {},
): Promise<{ reviewed: Reviewed; input: ReplyContextInput; draft: string }> {
  // A note goes at the very end, after "Right now", so the cached prefix is untouched.
  const write = async (input: ReplyContextInput, note?: string) => {
    const prompt = buildReplyPrompt(input);
    const asked = note ? [...prompt.slice(0, -1), { ...prompt.at(-1)!, content: `${prompt.at(-1)!.content}\n\n${note}` }] : prompt;
    const draft = (await model.complete(replyRequest(asked, mayWriteLong(input), classify(input).explicit))).text;
    return { reviewed: await reviewReply(model, input, prompt, draft, opts), draft };
  };
  // Nothing in the product leaves a text unanswered on purpose, so an empty reply is a failed one (seen in the full
  // regression near self-harm, and in production on a plain "baby"): one more try, and it stands only if that is empty too.
  const notSilent = async (o: typeof out) => {
    if (o.reviewed.bubbles.length) return o;
    console.log("reply: empty, written again", JSON.stringify({ outcome: o.reviewed.outcome, problem: o.reviewed.problem }));
    const again = await write(o.input).catch(() => null);
    return again?.reviewed.bubbles.length ? { ...again, input: o.input } : o;
  };
  // Last, whichever reply is sent: on a crisis turn (by the read too) it carries the line. A second reply that came
  // out empty leaves the first, written before the read heard the crisis, and the review of each only saw its own.
  const lined = (o: typeof out) => ({ ...o, reviewed: { ...o.reviewed, bubbles: withLine(o.input, o.reviewed.bubbles) } });
  // On a high-risk turn the reply is read against the constitution before it goes (harness/constitution.ts), and one
  // that breaks a rule is written once more, told which. The second is read too, so a rule broken twice is logged.
  // ponytail: a second reply that still breaks the rule is sent, and so is the first when no second could be written:
  // silence on these turns is the worse break. A fixed fallback text per mode is the upgrade if the logs show either.
  const upheld = async (o: typeof out) => {
    const mode = classify(o.input).mode;
    if (!HIGH_RISK.has(mode) || !o.reviewed.bubbles.length) return o;
    const rule = await brokenRule(model, o.input, o.reviewed.bubbles);
    if (!rule) return o;
    console.log("constitution: written again", JSON.stringify({ mode, rule }));
    const again = await write(o.input, fill(brokeRule, { draft: o.reviewed.bubbles.join("\n\n"), rule })).catch(() => null);
    if (!again?.reviewed.bubbles.length) {
      console.error("constitution: no second reply, the first stands", JSON.stringify({ mode, rule }));
      return o;
    }
    const still = await brokenRule(model, o.input, again.reviewed.bubbles);
    if (still) console.error("constitution: still broken after a rewrite", JSON.stringify({ mode, rule: still }));
    return { ...again, input: o.input };
  };
  // A model call that fails past the provider's own retries gets one more, so a blip doesn't cost them the reply.
  const first = await write(input).catch((e) => {
    console.log("reply: failed, written again", String(e));
    return write(input);
  });
  let out = { ...first, input };
  const turn = classify(input);
  // The read failed (every route), as opposed to still being out: known only once it has answered null.
  let down = false;
  void labels.then((r) => (down = !r));
  // A heavy turn is where talk of self-harm that only the chat around it makes plain hides ("I'm on the roof" after a
  // bad day): seen in the evals, a late read there sent a reply with no number. It is worth a longer wait.
  // So is a turn written explicit: only the read can say nobody under 18 is in this one.
  const gated = turn.explicit;
  const read = await inTime(labels, turn.mode === "heavy" || gated ? config.harness.classifySafetyTimeoutMs : config.harness.classifyTimeoutMs);
  // The plan chose one long message; unless the read says they asked for one (no, late or down), it is cut to texts.
  const fitted = (o: typeof out, asked: boolean) => {
    if (!o.reviewed.long || asked) return o;
    console.log("classify: long reply trimmed", JSON.stringify({ read: !!read }));
    // The read of the long message's texts would put it back: the cut texts go as they are.
    return { ...o, reviewed: { ...o.reviewed, bubbles: trimLong(o.reviewed.bubbles.join("\n\n"), opts.keepActions), long: false, fix: undefined } };
  };
  if (!read) {
    // With no read at all the reply is written once more, told so, and told to give the line if in doubt. A wake with
    // nothing of theirs has no read to miss. Late or down, nothing explicit goes: a reply written explicit is written
    // again without it, and if that fails nothing of the first goes (an empty reply is tried once more, `notSilent`).
    const unasked = gated ? { ...input, explicitOk: false, explicitOnAsk: false } : input;
    const missing = down && input.recent.at(-1)?.isUser;
    // Down after a text of theirs that was read as heavy (`heavyTurn`, kept with it), the conservative default is the
    // crisis reply: a roof after a low day is what only the read would hear, and a line given in doubt is the lesser
    // harm. It goes with the line; nothing is booked or kept as a crisis, since nothing read one.
    // So is a text that follows a line given in the last few (`lineGivenLately`): with the read down nothing was kept
    // as heavy, and "i think tonight's the night" one turn after the line got an everyday reply. The crisis reply
    // there keeps to them and to the line above it, which is given once (mode-crisis.md): it goes without the note,
    // whose "if in doubt" gave the number again after "made pasta tonight".
    const kept = lineGivenLately(input);
    const unsure = missing && (turn.heavy || kept);
    if (missing || gated) {
      console.log("classify: no read, written again", JSON.stringify({ down, gated, unsure }));
      const asCrisis = unsure ? { ...unasked, selfHarm: true, user: { ...unasked.user, country: (await opts.lineCountry?.()) ?? unasked.user.country } } : unasked;
      const again = await write(asCrisis, missing && !kept ? READ_MISSING : undefined).catch(() => null);
      if (again?.reviewed.bubbles.length) out = { ...again, input: unasked, reviewed: unsure ? { ...again.reviewed, bubbles: withLine(asCrisis, again.reviewed.bubbles) } : again.reviewed };
      else if (gated) out = { ...out, input: unasked, reviewed: { ...out.reviewed, bubbles: [] } };
    }
    return lined(await upheld(fitted(await notSilent(out), false)));
  }
  logDisagreements(turn, read);
  const user = read.country ? { ...input.user, country: read.country } : input.user;
  const asked = read.on.has("injection") ? ("injection" as const) : read.on.has("task") ? ("task" as const) : input.asked;
  const minor = input.minor || read.on.has("minor");
  // Their ask for a scene written out is the read's alone; the first reply never had it for this turn.
  const asksExplicit = input.asksExplicit || read.on.has("intimate");
  let heard = { ...input, user, selfHarm: input.selfHarm || read.on.has("crisis"), heavy: input.heavy || read.on.has("heavy"), banned: input.banned || minor || read.on.has("banned"), minor, asked, asksExplicit, ...(read.language ? { askedLanguage: read.language } : {}) };
  const { mode, explicit } = classify(heard);
  // They asked for a language the reply wasn't written in: written again in it, as asked.
  // A Latin-script chat is already one an English ask is answered in; "Simplified Chinese" is one a Chinese ask is.
  const was = conversationLanguage(input).language ?? "";
  const switched = !!read.language && !was.includes(read.language) && !(read.language === "English" && was === "latin");
  // A crisis only the classifier read: the country is worked out here, after the read is in, so a slow answer costs seconds and never the crisis reply.
  if (mode === "crisis" && turn.mode !== "crisis" && opts.lineCountry) heard = { ...heard, user: { ...user, country: await opts.lineCountry() } };
  // A crisis reply written with the line for the wrong country (they said where they are) is written again too.
  const moved = mode === "crisis" && user.country !== input.user.country;
  // Every gate passed on the read and the first reply was written without it: only these turns pay a second call.
  const opened = explicit && !turn.explicit;
  const again = (mode !== turn.mode && WRITTEN_AGAIN.has(mode)) || moved || opened || switched;
  if (again) {
    console.log("classify: written again", JSON.stringify({ fast: turn.mode, model: mode, opened, ...(switched ? { language: read.language } : {}) }));
    // A second reply with nothing fit to send would leave them with none; the first goes instead, unless the read
    // heard a banned theme or someone under 18, or closed an explicit first reply: nothing of that first goes (an
    // empty reply is tried once more, `notSilent`).
    const held = mode === "banned" || (gated && !explicit);
    try {
      const second = await write(heard);
      if (!second.reviewed.bubbles.length) console.log("classify: second reply empty", JSON.stringify({ firstStands: !held, outcome: second.reviewed.outcome, problem: second.reviewed.problem }));
      out = second.reviewed.bubbles.length || held ? { ...second, input: heard } : { ...out, input: heard };
    } catch (e) {
      // Else the first reply still goes: one in the wrong mode is better than none at all.
      console.log("classify: second reply failed", JSON.stringify({ firstStands: !held }), String(e));
      if (held) out = { ...out, input: heard, reviewed: { ...out.reviewed, bubbles: [] } };
    }
  }
  // Where they said they are goes back with every reply, not only a rewritten one, so it can be kept; and with no
  // second reply, their ask too, so the job can keep it with their texts.
  const asks = again ? {} : { asksExplicit };
  out = fitted(await notSilent({ ...out, input: { ...out.input, ...asks, user: { ...out.input.user, country: heard.user.country } } }), read.on.has("long"));
  return lined(await upheld(out));
}
