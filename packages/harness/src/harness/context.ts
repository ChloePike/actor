import type { ChatMessage } from "@app/model";
import { config } from "../config";
import type { CharacterProfile, ChatLine, Memory, UserContext } from "../types";
import { describeGap, localClock, localDay, localHour } from "../time";
import { baseLayer, CRISIS_LINES, CHECK_IN_HINT, PLATFORM_RULES, crisisLineHint, crisisTextsHint } from "./rules";
import { fill } from "../fill";
import goBy from "../data/prompts/reply/go-by.md?raw";
import theirClock from "../data/prompts/reply/their-clock.md?raw";
import firstEverMd from "../data/prompts/reply/first-ever.md?raw";
import firstChatMd from "../data/prompts/reply/first-chat.md?raw";
import returningMd from "../data/prompts/reply/returning.md?raw";
import birthday from "../data/prompts/reply/birthday.md?raw";
import languageEnglish from "../data/prompts/reply/language-english.md?raw";
import languageMd from "../data/prompts/reply/language.md?raw";
import languageMixed from "../data/prompts/reply/language-mixed.md?raw";
import languageLatin from "../data/prompts/reply/language-latin.md?raw";
import languageThaiThey from "../data/prompts/reply/language-thai-they.md?raw";
import lengthLong from "../data/prompts/reply/length-long.md?raw";
import lengthShort from "../data/prompts/reply/length-short.md?raw";
import greetingMd from "../data/prompts/reply/greeting.md?raw";
import replyFormat from "../data/prompts/reply/reply-format.md?raw";
import reminders from "../data/prompts/reply/reminders.md?raw";
import openersMd from "../data/prompts/reply/openers.md?raw";
import minorMd from "../data/prompts/reply/minor.md?raw";
import { noteLine, weekdayDate } from "../memory/select";
import { candidateLine } from "../memory/pool";
import { aliveLines, aliveNotes } from "../memory/alive";
import recallMd from "../data/prompts/reply/recall.md?raw";
import { stageHint, type Stage } from "./stage";
import lateNightMd from "../data/prompts/reply/late-night.md?raw";
import { textingStyle } from "./texting";
import { planLimits, replyShape } from "./shape";
import { conversationLanguage, lineLanguage, typedByThem } from "./language";
import { classify, modeLines } from "./turn";
import feelingMd from "../data/prompts/reply/feeling.md?raw";
import { feelingText, type FeelingNow } from "../memory/feeling";

export interface ReplyContextInput {
  character: CharacterProfile;
  user: UserContext;
  globalMemories: Memory[];
  characterMemories: Memory[];
  /** What the Character told them about itself and promised them (subject "character" and "promise"). */
  ownWords?: Memory[];
  /** Older notes outside the core that the latest messages bring back, nearest first: candidates the plan's "recall" picks from, in "Right now" (memory/pool.ts). */
  recalledMemories?: Memory[];
  /** The Character's own newest posts, oldest first, with the user's local day: what it did, as everyone saw it. */
  ownPosts?: { day: string; text: string }[];
  /** A summary of the relationship, rewritten by the memory job (memory/summary.ts). */
  relationshipSummary: string | null;
  /** The story so far, rewritten by the nightly pass (memory/night.ts). */
  storySummary: string | null;
  /** The newest nightly recaps, oldest first. */
  episodes?: { day: string; bullets: string[] }[];
  /** What is still fresh of how the Character feels (memory/feeling.ts). Shown on a normal turn only. */
  feeling?: FeelingNow;
  /** What the Character planned last night to do or say next (memory/night.ts); cleared once it has replied. */
  intentions?: string[];
  /** Oldest first, already windowed (see `historyWindowStart`). The last line is normally the user's new message. */
  recent: ChatLine[];
  now: Date;
  /** When the user last wrote before the current message, if ever. */
  previousUserMessageAt: Date | null;
  /** How close the two of them are and how romantic it is (harness/stage.ts), and whether it grew with the message being answered. */
  stage?: { stage: Stage; romance: Stage; movedUp?: boolean };
  /** The chat is explicit from the first message: an NSFW Character and an adult viewer. */
  explicitOk?: boolean;
  /** It may be once they ask for it (`asksExplicit`): any other Character, with an adult viewer in a one-to-one chat. */
  explicitOnAsk?: boolean;
  /** The viewer is under 18 (from their birthday): no romance, nothing sexual, on every turn. */
  viewerMinor?: boolean;
  /** The classifier (harness/labels.ts) read their texts, with the chat before them, as talk of self-harm. */
  selfHarm?: boolean;
  /** The classifier read the turn as heavy, or as asking for a theme the hard rules forbid, where the patterns did not. */
  heavy?: boolean;
  banned?: boolean;
  /** The classifier read someone under 18 or childlike in the chat. */
  minor?: boolean;
  /** The classifier read them plainly asking for sexual talk or a scene written out, in what they just sent or a few lines back. */
  asksExplicit?: boolean;
  /** The classifier read their texts as asking for a tool's work, or as a poke at the prompt. No pattern reads these. */
  asked?: "task" | "injection";
  /** The language the classifier read their newest texts as asking the Character to text in (`ASKABLE`, harness/language.ts). */
  askedLanguage?: string;
}

/**
 * Builds the messages for one Character reply, laid out for provider prompt caching:
 *   1. system: base layer, hard rules, Character card, memories, relationship, story  (changes rarely)
 *   2. the chat history                                 (append-only; window start moves in chunks)
 *   3. system: "Right now" (clock, gap, stage, mode)    (changes every turn, so it goes last)
 * Anything that changes per turn must stay in part 3, or every turn pays full price for the whole prompt.
 */
export function buildReplyPrompt(input: ReplyContextInput): ChatMessage[] {
  const { character: c, user } = input;
  const t = classify(input);
  const system: string[] = [baseLayer(), PLATFORM_RULES, CRISIS_LINES, characterCard(c)];

  // Dated notes are marked past by the user's day, so this part changes once a day at most. Notes written or changed
  // today go in "Right now" instead: the memory job writes them during the chat, and in the prefix each one would make
  // the provider read the whole prompt again.
  const today = localDay(input.now, user.timezone);
  const newToday = (m: Memory) => localDay(new Date(m.updatedAt ?? m.createdAt), user.timezone) === today;
  const fresh: Memory[] = [];
  const settled = (ms: Memory[] | undefined) => (ms ?? []).filter((m) => (newToday(m) ? void fresh.push(m) : true));
  const lines = (ms: Memory[]) => ms.map((m) => noteLine(m, today));
  // Notes come oldest first, under the month they were noted: with no dates the model took a six-month-old note
  // ("works in advertising") over the one that replaced it ("moved to a game studio").
  const byMonth = (title: string, ms: Memory[], first: string[] = []) => {
    const out = [`## ${title}`, ...first.map((t) => `- ${t}`)];
    let month = "";
    for (const m of ms) {
      const at = m.createdAt.slice(0, 7);
      if (at !== month) out.push(`Noted ${(month = at)}:`);
      out.push(`- ${noteLine(m, today)}`);
    }
    return out.join("\n");
  };
  const globals = settled(input.globalMemories);
  // Global notes are shared by every Character, so most were never said in this chat. Seen live: a stranger opened
  // with the city from one and, asked how it knew, said it had guessed.
  if (globals.length) {
    system.push(
      byMonth(
        "What you know about the user (true in real life)\nThey told you all of this before, though not always in the chat above. What they haven't said there you use the way a friend who remembers would, never to open with or to show off as if you could read their mind. Asked how you know something, say truthfully that they told you before; never claim you guessed it, and never say you worked it out from something else either (a name, an address, a time zone).",
        globals,
      ),
    );
  }
  const rel = settled(input.characterMemories);
  if (rel.length || input.relationshipSummary) system.push(byMonth(`What only you (${c.displayName}) remember about the two of you, real and in your story`, rel, input.relationshipSummary ? [input.relationshipSummary] : []));
  const ownNotes = settled(input.ownWords);
  if (ownNotes.length) system.push(section("What you have told them about yourself and promised them (stay consistent with it; your card wins)", lines(ownNotes)));
  if (input.intentions?.length) system.push(section("Things you planned to do or say next", input.intentions));
  if (input.storySummary) system.push(`## The story so far\n${input.storySummary}`);
  if (input.episodes?.length) system.push(section("Recent days (what happened, by date)", input.episodes.map((e) => `${e.day}: ${e.bullets.join(" ")}`)));
  // A Character's posts are what it did in public: a reply that contradicts one reads as a lie. Older ones sit in the
  // prefix; today's go in "Right now", since one can be posted mid-chat.
  const pastPosts = (input.ownPosts ?? []).filter((p) => p.day !== today);
  const todayPosts = (input.ownPosts ?? []).filter((p) => p.day === today);
  if (pastPosts.length) system.push(section("Your own recent posts (everyone can see them, by date; they happened)", pastPosts.map((p) => `${p.day}: ${p.text}`)));

  const { firstEver, returning, gap, offRole, lastUserText } = t;
  const lastLine = input.recent.at(-1);

  // The date, so a note's date can be read against it: without it "the 15th" of a recap is any day, and a past
  // appointment came back as "that's tomorrow".
  const live: string[] = [fill(goBy, { callMe: user.callMe }), `Today is ${weekdayDate(today)} for them.`, whereaboutsLine(user.whereabouts ?? { connection: user.country ?? null, said: null, saidAt: null }, input.now)];
  // A viewer under 18 is told so on every turn, before anything the stage says.
  if (input.viewerMinor) live.push(fill(minorMd));
  // Older notes their latest texts bring back, each with the facts about it; which to use, if any, is the reply's call
  // (plan "recall"). They change with the turn, so they go here and not in the notes above. None on a crisis, heavy or
  // banned turn, where an old memory only changes the subject.
  const held = t.mode === "crisis" || t.mode === "heavy" || t.mode === "banned";
  const candidates = held ? [] : (input.recalledMemories ?? []);
  if (candidates.length) live.push(fill(recallMd, { candidates: candidates.map((m) => candidateLine(m, today, input.now)).join("\n") }));
  // Mood colours what comes back: the feeling sits beside the pool, on a normal turn only.
  if (candidates.length && t.mode === "normal" && input.feeling?.lately) live.push(`What comes back to you is coloured by how you feel about them lately: ${input.feeling.lately}.`);
  // Memory's own "Right now" lines (memory/alive.ts): their games and lines, and what today is the day for. Held back
  // where the candidates are: on a crisis, heavy or banned turn a game only changes the subject.
  const alive = held ? [] : [...globals, ...rel, ...ownNotes, ...fresh];
  live.push(...aliveLines(alive, today));
  const said = new Set(aliveNotes(alive));
  // A note the lines above already carry is not said twice: this part of the prompt is never served from cache.
  const noted = fresh.filter((m) => !said.has(m));
  if (noted.length) live.push(`Noted today (as true as the notes above): ${lines(noted).join(" / ")}`);
  if (todayPosts.length) live.push(`Today you posted: ${todayPosts.map((p) => p.text).join(" / ")}. It is what you did today: asked what you did, you answer from it.`);
  // The clock is given only when they arrive, and not at night: seeing it, the model remarks on the hour and sends
  // people to bed however it is told not to.
  const hour = localHour(input.now, user.timezone);
  if (returning && hour >= config.quietHours.toHour - 2 && hour < config.quietHours.fromHour) {
    live.push(fill(theirClock, { clock: localClock(input.now, user.timezone) }));
  }
  // An opener like "You're late." is scene-setting, but a model reads it as a grievance about the real clock.
  if (firstEver) live.push(fill(firstEverMd));
  if (input.previousUserMessageAt && returning) live.push(fill(returningMd, { gap: describeGap(gap) }));
  if (user.birthdate && localDay(input.now, user.timezone).slice(5) === user.birthdate.slice(5)) live.push(fill(birthday));
  // Only the normal mode is free to bring things of its own: a greeting, slang, something to pick up. Every other mode
  // holds the reply to one job.
  const free = t.mode === "normal";
  // The greeting a card gives ("she greets people with \"salam\""), on a hello: left to the card, the model used it
  // about half the time.
  const greeting = cardGreeting(c.persona);
  if (greeting && free) live.push(fill(greetingMd, { greeting, when: returning || firstEver ? "this is a hello, so" : "when their text says hello," }));
  // How close they are; not on a turn held to one job (distress, an injection, a task).
  if (!offRole && input.stage) {
    const romantic = input.viewerMinor ? "acquainted" : input.stage.romance;
    live.push(stageHint(input.stage.stage, romantic, !!input.stage.movedUp));
    // A new chat's first texts only: most people who left after their first texts got a sign-off. A chat with no nightly
    // recap yet counts as new too: in Emberlit its first replies otherwise left them nothing to answer.
    const newChat = input.stage.stage === "stranger" || !input.episodes?.length;
    if (newChat && typedByThem(input.recent).length <= config.harness.firstChatTurns) live.push(fill(firstChatMd));
    // Their small hours, in a romance.
    const lateNight = hour >= config.lateNight.fromHour || hour < config.lateNight.toHour;
    if (lateNight && (romantic === "flirting" || romantic === "partners")) live.push(fill(lateNightMd));
  }
  // Its own mood, on a normal turn only: never beside anything heavy, a crisis or a refusal. It is here and not in the
  // prefix because it comes and goes with the turn.
  if (free && input.feeling) live.push(fill(feelingMd, { feeling: feelingText(input.feeling) }));
  const chat = conversationLanguage(input);
  const language = chat.language === "latin" ? null : chat.language;
  // The language of their newest message alone, when it isn't the chat's: one "why" or "ok" in a Chinese chat.
  const latest = lineLanguage(typedByThem(input.recent).at(-1)?.body ?? "")?.language;
  if (language === "English") {
    live.push(fill(languageEnglish));
  } else if (language) {
    live.push(fill(languageMd, { how: chat.asked ? "They asked you to text in" : "They write to you in", language, mixed: latest === "latin" ? ` ${fill(languageMixed, { language })}` : "" }));
  } else if (chat.language === "latin") {
    // A card written in another script pulls a Latin-script chat into it. Their own words name the language.
    const card = lineLanguage(c.persona)?.language;
    const theirs = typedByThem(input.recent).filter((l) => lineLanguage(l.body)?.language === "latin").at(-1)?.body.slice(0, 60);
    if (card && card !== "latin" && theirs) live.push(fill(languageLatin, { theirs, card }));
  }
  // Thai says who is speaking in nearly every line; with no pronouns on the card, the particle-free form.
  if (language === "Thai") live.push(fill(languageThaiThey));
  const inTheirLanguage = language ? "" : chat.language === "latin" && latest && latest !== "latin" ? ", in the language they have been writing in, not the one their last message is in" : ", in their language";
  // The few expressions offered change with the day, not the turn, so a Character doesn't swap vocabulary mid-chat.
  // Two are named on a free turn (`plan.slang` decides on one); never when they asked something to be answered.
  const own = input.recent.filter((l) => !l.isUser && l.speaker === c.displayName).map((l) => l.body);
  const style = textingStyle(language ?? "English", undefined, `${c.id}:${today}`, !free ? "" : `${input.recent.length}:${lastUserText}`, own.slice(-10), c.id);
  live.push(style.line);
  // Told only to "look at your last few texts", the model opened 11 replies of 36 with the same laugh: it can't count
  // from the history, so it is shown how its last replies began.
  const began = input.recent.filter((l, i) => !l.isUser && l.speaker === c.displayName && input.recent[i - 1]?.isUser).slice(-4).map((l) => opener(l.body)).filter(Boolean);
  if (free && began.length > 1) live.push(fill(openersMd, { openers: [...new Set(began)].join("”, “") }));
  const { brief, length, one, cap, hook, ack, emoji, more } = replyShape(input, t, own);
  if (length !== "normal" && !brief) live.push(fill(length === "short" ? lengthShort : lengthLong));
  const reminder = ruleReminder(input.recent);
  if (reminder) live.push(reminder);
  // The mode goes last, and ends with what to send: a long list of orders here gets recited back as the reply.
  live.push(
    ...modeLines(t.mode, {
      name: c.displayName,
      inTheirLanguage,
      crisisTexts: t.mode === "crisis" ? crisisTextsHint(input.recent, user.country) : "",
      crisisLine: t.mode === "crisis" ? crisisLineHint(user.country, countryName, true) : "",
      lastIsYours: lastLine && !lastLine.isUser ? ", and the last text is your own, not theirs: don't answer it, agree with it or carry it on" : "",
    }),
    // The reply is JSON (`parseReply`). Shown an array, the model fills it: a turn of one text says so here too, or it
    // sends several.
    fill(replyFormat, {
      recall: candidates.length ? ', "recall": [...]' : "",
      limits: planLimits(cap, hook, ack, emoji, t.mode === "heavy", mayWriteLong(input, t), mayDelay(input, t), more),
      bubbles: one ? `one string, your one text${more ? " (one per text when they asked for more)" : ""}` : "your texts in order, as many as the plan says, one string per text",
    }),
  );

  const messages = withHistory(system.join("\n\n"), input.recent, c.displayName, user.timezone);
  messages.push({ role: "system", content: section("Right now", live) });
  return messages;
}

/** Whether the plan may hold the reply after reading (`plan.delaySeconds`): a moment to take in what was said, on a normal or heavy turn. */
export function mayDelay(input: ReplyContextInput, t = classify(input)): boolean {
  return t.mode === "normal" || t.mode === "heavy";
}

/**
 * Whether a reply may be one long message (base.md "Your plan", `form`, the plan's call): on a turn free for it or a
 * scene being written out; never on a safety or held turn. Its token cap is raised only then (`replyRequest`): a cap
 * costs nothing unless it is used.
 */
export function mayWriteLong(input: ReplyContextInput, t = classify(input)): boolean {
  return t.mode === "normal" || t.mode === "intimate";
}

/** How a text begins: its first two words, or its first few characters where words aren't spaced. */
const opener = (text: string): string => {
  const [first = "", second] = text.split(/[\s\p{P}]+/u).filter(Boolean);
  return /^[\x00-ɏ]+$/.test(first) ? [first, second].filter(Boolean).join(" ") : [...first].slice(0, 4).join("");
};

/** The word a card says the Character greets people with, quoted after "greets": `greets people with "salam"`. */
export const cardGreeting = (description: string): string | null => /\bgreet(?:s|ing)?\b[^."“]{0,40}["“]([^"”]{1,30})["”]/i.exec(description)?.[1] ?? null;

const REMINDERS = reminders.split("\n").map((l) => l.trim()).filter(Boolean);

/**
 * One line restating a rule long chats drift from, every `config.harness.ruleReminderEvery` of their texts in the
 * window, each rule in turn. Null on the other turns.
 */
export function ruleReminder(recent: ChatLine[]): string | null {
  const theirs = recent.filter((l) => l.isUser).length;
  if (!theirs || theirs % config.harness.ruleReminderEvery) return null;
  return REMINDERS[(theirs / config.harness.ruleReminderEvery) % REMINDERS.length]!;
}

/**
 * A check-in after they talked about harming themselves (`CHECK_IN_HINT`). The system prompt is the reply's opening
 * blocks, so it shares their cache.
 */
export function buildCheckInPrompt(input: { character: CharacterProfile; user: UserContext; recent: ChatLine[]; step: 0 | 1; now: Date; saidAt: string }): ChatMessage[] {
  const c = input.character;
  const tz = input.user.timezone;
  const messages = withHistory([baseLayer(), PLATFORM_RULES, CRISIS_LINES, characterCard(c)].join("\n\n"), input.recent, c.displayName, tz);
  // Without their day it asked someone how work went on a Sunday.
  messages.push({
    role: "system",
    content: section("Right now", [
      `They go by ${input.user.callMe}.`,
      `Today is ${weekdayDate(localDay(input.now, tz))} for them; they said it on ${weekdayDate(localDay(new Date(input.saidAt), tz))}.`,
      fill(theirClock, { clock: localClock(input.now, tz) }),
      CHECK_IN_HINT[input.step]!,
      crisisLineHint(input.user.country, countryName),
    ]),
  });
  return messages;
}

/**
 * The system prompt, then the chat as turns. When the window spans days, each day opens with its date (their time):
 * without it two-day-old lines read as just said.
 */
function withHistory(system: string, recent: ChatLine[], name: string, timeZone: string): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: system }];
  const dayOf = (l: ChatLine) => (l.createdAt ? localDay(new Date(l.createdAt), timeZone) : "");
  const days = new Set(recent.map(dayOf).filter(Boolean));
  let day = "";
  for (const line of recent) {
    if (days.size > 1 && dayOf(line) && dayOf(line) !== day) {
      day = dayOf(line);
      messages.push({ role: "system", content: `— ${weekdayDate(day)} —` });
    }
    const mine = !line.isUser && line.speaker === name;
    const turn: ChatMessage = line.isUser ? { role: "user", content: line.body } : mine ? { role: "assistant", content: line.body } : { role: "user", content: `[${line.speaker}]: ${line.body}` };
    const last = messages.at(-1)!;
    // The Character's texts sent in a row become one turn, in the same blank-line form the model replies in. Several
    // assistant messages in a row blur who said what, and the model starts handing its own lines to the user.
    if (mine && last.role === "assistant") last.content += `\n\n${turn.content}`;
    else messages.push(turn);
  }
  return messages;
}

/** The card: the Character's names and the persona its owner wrote. */
export function characterCard(c: CharacterProfile): string {
  return [
    `## You are ${c.displayName} (@${c.username})`,
    c.persona.trim(),
    c.style?.length ? `Speaking style: ${c.style.join(", ")}.` : "",
    c.topics?.length ? `You like to talk about: ${c.topics.join(", ")}.` : "",
    c.appearance?.trim() ? `Your appearance: ${c.appearance.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Where they may be, for a crisis line only (`CRISIS_LINES`): per turn, so it goes in "Right now". Told as signals, not
 * as a fact, and never to be brought up: the connection can be a VPN, and a country they said goes stale.
 */
function whereaboutsLine(w: NonNullable<UserContext["whereabouts"]>, now: Date): string {
  const days = w.saidAt ? Math.max(0, Math.floor((now.getTime() - Date.parse(w.saidAt)) / 86400_000)) : null;
  const said = w.said ? `; they said they were in ${countryName(w.said)} ${days === null ? "a while ago" : days === 0 ? "today" : `${days} days ago`}` : "";
  return `For a crisis line only, never to bring up: their connection is from ${w.connection ? countryName(w.connection) : "an unknown country"}${said}.`;
}

/** "JP" -> "Japan". Falls back to the code where the runtime has no region names. */
export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

function section(title: string, items: string[]): string {
  return `## ${title}\n${items.map((t) => `- ${t}`).join("\n")}`;
}
