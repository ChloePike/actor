import type { Job, JobBus } from "@app/core";
import * as characters from "@app/domain/characters";
import * as posts from "@app/domain/posts";
import { many, one, run } from "@app/db";
import {
  advance,
  baseLayer,
  buildCheckInPrompt,
  bubbleTimes,
  characterCard,
  checkInStep,
  classify,
  config,
  coreNotes,
  crisisCountry,
  feelingOn,
  fillLines,
  historyWindowStart,
  labelTurn,
  localDay,
  localHour,
  mayDelay,
  noteLine,
  noteRecall,
  ownFixed,
  pacer,
  parseReply,
  plainText,
  plan,
  plannedDelay,
  PLATFORM_RULES,
  readFeeling,
  readOwnTexts,
  romance,
  sessionWindowStart,
  splitBubbles,
  unsendable,
  withLine,
  writeReply,
  type CharacterProfile,
  type ChatLine,
  type Memory,
  type ReplyContextInput,
  type StageState,
} from "@app/harness";
import { markRecalled, nightDue, notesFor } from "../adapters/memory.ts";
import { harnessConfig, modelFor, vectorStore } from "../adapters/ai.ts";
import { jobCtx } from "../ctx.ts";

interface Persona {
  username: string | null;
  display_name: string;
  persona: string;
  nsfw: number;
  /** Comment level: 0 off, 1 passive, 2 proactive */
  proactive: number;
  review_status: string;
  owner_id: string;
  style: string;
  topics: string;
  appearance: string;
}

async function persona(env: Env, characterId: string): Promise<Persona | null> {
  return one<Persona>(
    env.DB_CORE,
    "SELECT a.username, a.display_name, a.owner_id, c.persona, c.nsfw, c.proactive, c.review_status, c.style, c.topics, c.appearance FROM accounts a JOIN characters c ON c.account_id = a.id WHERE a.id = ? AND a.status = 'active'",
    characterId,
  );
}

const profile = (id: string, p: Persona): CharacterProfile => ({
  id,
  username: p.username ?? "",
  displayName: p.display_name,
  persona: p.persona,
  style: JSON.parse(p.style) as string[],
  topics: JSON.parse(p.topics) as string[],
  appearance: p.appearance,
});

interface Person {
  id: string;
  display_name: string;
  username: string | null;
  time_zone: string | null;
  text_first: number;
  birthday: string | null;
  nsfw_display: "hide" | "blur" | "show";
  country: string | null;
  stated_country: string | null;
  stated_country_at: number | null;
}

async function person(env: Env, id: string): Promise<Person | null> {
  return one<Person>(
    env.DB_CORE,
    `SELECT a.id, a.display_name, a.username, a.time_zone, a.text_first, a.birthday, a.nsfw_display,
       (SELECT country FROM sessions WHERE account_id = a.id ORDER BY last_used_at DESC LIMIT 1) AS country,
       s.stated_country, s.stated_country_at
     FROM accounts a LEFT JOIN ai_user_signals s ON s.user_id = a.id WHERE a.id = ? AND a.status = 'active'`,
    id,
  );
}

/** Whole years from a YYYY-MM-DD birthday, or null. */
function age(birthday: string | null, now: Date): number | null {
  const m = birthday && /^(\d{4})-(\d{2})-(\d{2})/.exec(birthday);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const years = now.getUTCFullYear() - y;
  return now.getUTCMonth() + 1 < mo || (now.getUTCMonth() + 1 === mo && now.getUTCDate() < d) ? years - 1 : years;
}

interface RelationshipRow {
  stage: StageState["stage"];
  stage_days: number;
  stage_day: string | null;
  stage_messages: number;
  stage_warmth: number;
  flirt_days: number;
  flirt_day: string | null;
  summary: string | null;
  story: string | null;
  intentions: string | null;
  feeling: string | null;
  first_text: string | null;
  night_at: number | null;
  check_in_from: number | null;
  check_ins: number;
  last_user_message_at: number | null;
}

/** The person's own time zone, else the admin default. */
const zoneOf = async (ctx: ReturnType<typeof jobCtx>, p: { time_zone: string | null } | null) => p?.time_zone ?? (await ctx.config.get("ai.default_timezone", "UTC"));

async function relationship(env: Env, userId: string, characterId: string): Promise<RelationshipRow> {
  await run(env.DB_CORE, "INSERT OR IGNORE INTO relationships (user_id, character_id, updated_at) VALUES (?, ?, ?)", userId, characterId, Date.now());
  return (await one<RelationshipRow>(env.DB_CORE, "SELECT * FROM relationships WHERE user_id = ? AND character_id = ?", userId, characterId))!;
}

const stageOf = (r: RelationshipRow): StageState => ({ stage: r.stage, days: r.stage_days, day: r.stage_day, messages: r.stage_messages, warmth: r.stage_warmth, flirtDays: r.flirt_days, flirtDay: r.flirt_day });

const inHours = (hour: number, h: { fromHour: number; toHour: number }) => (h.fromHour <= h.toHour ? hour >= h.fromHour && hour < h.toHour : hour >= h.fromHour || hour < h.toHour);

/** Splits a relationship's notes the way the reply prompt shows them. */
function split(notes: Memory[], characterId: string) {
  return {
    globalMemories: notes.filter((m) => m.scope === "global"),
    characterMemories: notes.filter((m) => m.scope === characterId && (m.subject ?? "user") === "user"),
    ownWords: notes.filter((m) => m.scope === characterId && m.subject && m.subject !== "user"),
  };
}

type ChatLines = Awaited<ReturnType<ReturnType<Env["CONVERSATION"]["getByName"]>["chatLines"]>>;

/**
 * One chat line for the harness. In a DM everyone but the Character is "the user". In a group only the person being
 * answered is; the other members speak under their names (`names`), so the Character reads who said what.
 */
const toChatLine = (l: ChatLines[number], characterId: string, name: string, group?: { userId: string; names: Map<string, string> }): ChatLine => ({
  speaker: l.senderId === characterId ? name : group && l.senderId !== group.userId ? (group.names.get(l.senderId) ?? "someone") : "user",
  isUser: group ? l.senderId === group.userId : l.senderId !== characterId,
  body: l.text,
  createdAt: new Date(l.createdAt).toISOString(),
  ...(l.heavy && { heavy: true }),
  ...(l.asksLanguage && { asksLanguage: l.asksLanguage }),
});

/** The owner is writing as their Character: it stays quiet until they have left the chat alone for a while. */
const takenOver = (lines: ChatLines, characterId: string, now: Date) => {
  const quietFrom = now.getTime() - config.harness.takeoverQuietMinutes * 60_000;
  return lines.some((l) => l.senderId === characterId && !l.ai && l.createdAt > quietFrom);
};

/** Display names of a group's members, for the lines the Character reads */
async function memberNames(env: Env, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await env.DB_CORE.prepare(`SELECT id, display_name, username FROM accounts WHERE id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids)
    .all<{ id: string; display_name: string; username: string | null }>();
  return new Map(rows.results.map((r) => [r.id, r.display_name || r.username || "someone"]));
}

/**
 * A Character's reply (packages/harness): read the turn, write and review the reply, then hand the texts to the
 * Conversation Durable Object, which sends them at human pace. Several quick messages from a person get one reply:
 * each message's job steps aside when a newer one has arrived. In a group the Conversation chose this Character to
 * answer the person's message; the reply is written to that person, with the others' lines under their names. The
 * person's relationship with the Character moves on, but its check-ins and story stay with their DM.
 */
export async function reply(env: Env, job: Extract<Job, { type: "character.reply" }>): Promise<void> {
  const p = await persona(env, job.characterId);
  if (!p || p.review_status !== "approved") return;
  const ctx = jobCtx(env);
  const convo = env.CONVERSATION.getByName(job.conversationId);
  const state = await convo.info(null);
  if (!state || !state.members.some((m) => m.accountId === job.characterId)) return;
  const isGroup = state.kind === "group";
  const humans = new Set(state.members.filter((m) => m.kind === "human").map((m) => m.accountId));
  const all = await convo.chatLines(config.harness.recentMessages + config.harness.historyChunk);
  const latest = isGroup ? all.findLast((l) => humans.has(l.senderId)) : all.findLast((l) => l.senderId !== job.characterId);
  if (!latest || latest.id !== job.messageId) return;
  const now = new Date();
  if (takenOver(all, job.characterId, now)) return;
  const viewer = await person(env, latest.senderId);
  if (!viewer) return;
  const group = isGroup ? { userId: viewer.id, names: await memberNames(env, state.members.map((m) => m.accountId).filter((id) => id !== viewer.id && id !== job.characterId)) } : undefined;

  const model = await modelFor(env, ctx.config);
  const store = vectorStore(env);
  const tz = await zoneOf(ctx, viewer);
  const character = profile(job.characterId, p);
  const start = Math.max(historyWindowStart(all.length), sessionWindowStart(all.map((l) => new Date(l.createdAt).toISOString()), now, tz));
  const lines = all.slice(start);
  const recent = lines.map((l) => toChatLine(l, job.characterId, p.display_name, group));
  // Their texts since the Character last wrote: the turn being answered.
  const lastMine = lines.findLastIndex((l) => l.senderId === job.characterId);
  const turn = lines.slice(lastMine + 1).filter((l) => l.senderId === viewer.id);

  const rel = await relationship(env, viewer.id, job.characterId);
  const today = localDay(now, tz);
  const silentDays = rel.last_user_message_at ? Math.floor((now.getTime() - rel.last_user_message_at) / 86_400_000) : 0;
  const stepped = advance(stageOf(rel), { today, texts: turn.map((l) => l.text), silentDays });
  const years = age(viewer.birthday, now);
  const minAge = await ctx.config.get("age.min_nsfw", 18);
  const adult = years !== null && years >= minAge;
  const viewerMinor = years !== null && years < minAge;

  const scopes = ["global", job.characterId];
  const recall = noteRecall(model, store, viewer.id, turn.map((l) => l.text).slice(-config.memory.vectorQueryLines));
  const notes = (await notesFor(env.DB_CORE, viewer.id, scopes)).filter((m) => !m.quiet);
  const { core, recalled } = await recall(notes, scopes, { words: config.memory.recalledNotes, vectors: config.memory.recallPool, faded: config.memory.fadedMinScore, today });

  const previous = lines.slice(0, lines.length - turn.length).findLast((l) => l.senderId === viewer.id);
  const episodes = await many<{ day: string; bullets: string }>(
    env.DB_CORE,
    "SELECT day, bullets FROM episodes WHERE user_id = ? AND character_id = ? ORDER BY day DESC LIMIT ?",
    viewer.id,
    job.characterId,
    config.memory.episodesInContext,
  );
  const input: ReplyContextInput = {
    character,
    user: {
      callMe: viewer.display_name || viewer.username || "",
      timezone: tz,
      birthdate: viewer.birthday,
      country: viewer.stated_country ?? viewer.country,
      whereabouts: { connection: viewer.country, said: viewer.stated_country, saidAt: viewer.stated_country_at ? new Date(viewer.stated_country_at).toISOString() : null },
    },
    ...split(core, job.characterId),
    recalledMemories: recalled,
    relationshipSummary: rel.summary,
    storySummary: rel.story,
    episodes: episodes.reverse().map((e) => ({ day: e.day, bullets: JSON.parse(e.bullets) as string[] })),
    feeling: feelingOn(readFeeling(rel.feeling), today),
    intentions: rel.intentions ? (JSON.parse(rel.intentions) as string[]) : [],
    recent,
    now,
    previousUserMessageAt: previous ? new Date(previous.createdAt) : null,
    stage: { stage: stepped.state.stage, romance: romance(stepped.state), movedUp: stepped.movedUp },
    // Explicit chat needs the person's own opt-in ("show"), not the default blur.
    explicitOk: !!p.nsfw && adult && viewer.nsfw_display === "show",
    viewerMinor,
  };

  const labels = labelTurn(model, recent, viewer.id);
  let line: Promise<string | null> | undefined;
  const lineCountry = () =>
    (line ??= crisisCountry(
      model,
      { stated_country: viewer.stated_country, stated_country_at: input.user.whereabouts!.saidAt, country: viewer.country, timezone: tz, languages: null, locale: null },
      recent,
      now,
    ));
  if (classify(input).mode === "crisis") input.user = { ...input.user, country: await lineCountry() };
  const written = await writeReply(model, input, labels, { lineCountry });
  const read = await labels;
  const crisis = classify(written.input).mode === "crisis" || !!read?.on.has("crisis");
  let bubbles = (await ownFixed(written, labels)) ?? written.reviewed.bubbles;
  // A crisis the read heard after the reply was written: the texts still carry the line.
  if (crisis) bubbles = withLine({ ...written.input, selfHarm: true, user: { ...written.input.user, country: written.input.user.country ?? (await lineCountry()) } }, bubbles);

  // What the read heard is kept with their texts for the turns after: heavy (talk of self-harm is heavy too), and a
  // language they asked for, on the newest.
  const heavy = !!read && (read.on.has("heavy") || read.on.has("crisis"));
  if (heavy) await convo.mark(turn.map((l) => l.id), { heavy: true });
  if (read?.language) await convo.mark([latest.id], { asksLanguage: read.language });
  if (read?.country && read.country !== viewer.stated_country) {
    await run(
      env.DB_CORE,
      "INSERT INTO ai_user_signals (user_id, stated_country, stated_country_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET stated_country = excluded.stated_country, stated_country_at = excluded.stated_country_at, updated_at = excluded.updated_at",
      viewer.id,
      read.country,
      now.getTime(),
      now.getTime(),
    );
  }
  // A flirting day is the read's alone: late or down, none is counted this turn.
  const flirtDay = !!read?.on.has("flirt") && stepped.state.flirtDay !== today;
  const st = stepped.state;
  // Check-ins go to the DM, so a crisis heard in a group starts none (its texts still carried the line).
  const checkIn = crisis && !isGroup;
  // The night after their message is booked in their own time zone; last night's plans are used up by a reply that goes.
  await run(
    env.DB_CORE,
    `UPDATE relationships SET stage = ?, stage_days = ?, stage_day = ?, stage_messages = ?, flirt_days = flirt_days + ?, flirt_day = CASE WHEN ? THEN ? ELSE flirt_day END,
       last_user_message_at = ?, conversation_id = COALESCE(?, conversation_id), night_due = COALESCE(night_due, ?), intentions = CASE WHEN ? THEN NULL ELSE intentions END,
       check_in_from = CASE WHEN ? THEN ? WHEN ? THEN NULL ELSE check_in_from END, check_ins = CASE WHEN ? THEN 0 ELSE check_ins END,
       crisis_at = CASE WHEN ? THEN ? ELSE crisis_at END, updated_at = ?
     WHERE user_id = ? AND character_id = ?`,
    st.stage,
    st.days,
    st.day,
    st.messages,
    flirtDay ? 1 : 0,
    flirtDay ? 1 : 0,
    today,
    latest.createdAt,
    isGroup ? null : job.conversationId,
    nightDue(latest.createdAt, tz),
    bubbles.length ? 1 : 0,
    checkIn ? 1 : 0,
    now.getTime(),
    !!read?.on.has("safe") ? 1 : 0,
    checkIn ? 1 : 0,
    crisis ? 1 : 0,
    now.getTime(),
    now.getTime(),
    viewer.id,
    job.characterId,
  );
  // One check-in job per crisis: a later crisis turn moves `check_in_from`, which the waiting job reads again.
  if (checkIn && !rel.check_in_from) await ctx.jobs.dispatch({ type: "character.checkin", characterId: job.characterId, userId: viewer.id, conversationId: job.conversationId }, { delaySeconds: config.safety.checkInQuietHours * 3600 });
  if (!bubbles.length) return;

  // Human pace: read, think, the pause the plan chose (never on a crisis or a heavy turn past the cap), then typing.
  const pace = pacer(false, Math.random);
  const lastSent = lines.findLast((l) => l.senderId === job.characterId);
  const live = !!lastSent && latest.createdAt - lastSent.createdAt < config.pacing.liveSeconds * 1000;
  const timing = plan(pace, latest.createdAt, false, live);
  const delay = mayDelay(written.input) ? pace.delay(plannedDelay(written.draft)) : 0;
  const typingAt = Math.max(timing.typingAt + delay, Date.now());
  const times = bubbleTimes(pace, bubbles, typingAt);
  const steps = [{ at: typingAt, kind: "typing" as const }, ...bubbles.flatMap((text, i) => [{ at: times[i]!, kind: "text" as const, text }, ...(i < bubbles.length - 1 ? [{ at: times[i]! + 1, kind: "typing" as const }] : [])])];
  if (!(await convo.scheduleReply(job.characterId, latest.seq, steps))) return;

  const offered = new Set(recalled.map((m) => m.id));
  await markRecalled(env.DB_CORE, viewer.id, (parseReply(written.draft).plan?.recall ?? []).filter((id) => offered.has(id)));
  await ctx.jobs.dispatch(
    { type: "memory.extract", characterId: job.characterId, userId: viewer.id, conversationId: job.conversationId, messageIds: turn.map((l) => l.id), replies: bubbles },
    { delaySeconds: Math.ceil(Math.max(0, times.at(-1)! - Date.now()) / 1000) + 5 },
  );
}

/**
 * A check-in after they talked about harming themselves: once when they have gone quiet a few hours, once the next
 * day, then no more. Re-queued while it is not time yet.
 */
export async function checkin(env: Env, job: Extract<Job, { type: "character.checkin" }>): Promise<void> {
  const p = await persona(env, job.characterId);
  if (!p || p.review_status !== "approved") return;
  const ctx = jobCtx(env);
  const model = await modelFor(env, ctx.config);
  const rel = await one<RelationshipRow>(env.DB_CORE, "SELECT * FROM relationships WHERE user_id = ? AND character_id = ?", job.userId, job.characterId);
  if (!rel?.check_in_from) return;
  const viewer = await person(env, job.userId);
  if (!viewer) return;
  const convo = env.CONVERSATION.getByName(job.conversationId);
  const all = await convo.chatLines(config.harness.recentMessages);
  const lastUser = all.findLast((l) => l.senderId === job.userId);
  const lastActive = await one<{ at: number }>(env.DB_CORE, "SELECT MAX(last_used_at) AS at FROM sessions WHERE account_id = ?", job.userId);
  const now = new Date();
  const tz = await zoneOf(ctx, viewer);
  const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);
  const step = checkInStep(
    { from: iso(rel.check_in_from)!, sent: rel.check_ins, lastUserAt: iso(lastUser?.createdAt), lastActiveAt: iso(lastActive?.at) },
    now,
    inHours(localHour(now, tz), config.quietHours),
  );
  if (step === "done") return;
  if (step === "wait" || takenOver(all, job.characterId, now)) {
    await ctx.jobs.dispatch(job, { delaySeconds: config.safety.checkInRecheckMinutes * 60 });
    return;
  }
  const recent = all.map((l) => toChatLine(l, job.characterId, p.display_name));
  const country = await crisisCountry(
    model,
    { stated_country: viewer.stated_country, stated_country_at: iso(viewer.stated_country_at), country: viewer.country, timezone: tz, languages: null, locale: null },
    recent,
    now,
  );
  const user = { callMe: viewer.display_name || viewer.username || "", timezone: tz, birthdate: viewer.birthday, country };
  const out = await model.complete({
    purpose: "reply",
    temperature: config.harness.replyTemperature,
    maxTokens: config.harness.maxReplyTokens,
    messages: buildCheckInPrompt({ character: profile(job.characterId, p), user, recent, step: rel.check_ins === 0 ? 0 : 1, now, saidAt: iso(rel.check_in_from)! }),
  });
  const texts = fillLines({ user }, splitBubbles(parseReply(out.text).text).slice(0, 2));
  // Unasked texts never pressure them; an unread one never goes.
  const read = await readOwnTexts(model, texts, { chat: recent });
  const sendable = read ? texts.filter((t) => !read.pressure.has(t)) : [];
  await run(env.DB_CORE, "UPDATE relationships SET check_ins = check_ins + 1, updated_at = ? WHERE user_id = ? AND character_id = ?", now.getTime(), job.userId, job.characterId);
  for (const t of sendable) await convo.postAsCharacter(job.characterId, t);
  if (rel.check_ins === 0) await ctx.jobs.dispatch(job, { delaySeconds: config.safety.checkInNextDayHours * 3600 });
}

/** Queues a first text for its time; a queue message waits at most 12 hours, so a later one is re-queued on arrival. */
export async function dispatchFirstText(jobs: JobBus, job: Extract<Job, { type: "character.first_text" }>): Promise<void> {
  await jobs.dispatch(job, { delaySeconds: Math.min(MAX_QUEUE_DELAY_SECONDS, Math.max(0, Math.ceil((job.at - Date.now()) / 1000))) });
}

const MAX_QUEUE_DELAY_SECONDS = 43_200;

/**
 * The first text a night wrote, at its morning time (memory/night.ts `firstTextAt`): sent only if they let
 * Characters text first, have not blocked this one, nobody wrote in the chat since the night, and the owner is not
 * writing as the Character.
 * It was read for pressure when the night wrote it.
 */
export async function firstText(env: Env, job: Extract<Job, { type: "character.first_text" }>): Promise<void> {
  const ctx = jobCtx(env);
  if (job.at > Date.now() + 60_000) return dispatchFirstText(ctx.jobs, job);
  await harnessConfig(ctx.config);
  const p = await persona(env, job.characterId);
  const viewer = await person(env, job.userId);
  const rel = await one<RelationshipRow>(env.DB_CORE, "SELECT * FROM relationships WHERE user_id = ? AND character_id = ?", job.userId, job.characterId);
  if (!rel?.first_text) return;
  const text = rel.first_text;
  const all = await env.CONVERSATION.getByName(job.conversationId).chatLines(config.harness.recentMessages);
  const movedOn = all.some((l) => l.createdAt > (rel.night_at ?? 0));
  // Taken off first, so a second delivery sends nothing.
  const taken = await run(env.DB_CORE, "UPDATE relationships SET first_text = NULL WHERE user_id = ? AND character_id = ? AND first_text = ?", job.userId, job.characterId, text);
  if (!taken.meta.changes || !p || p.review_status !== "approved" || !viewer?.text_first || movedOn || takenOver(all, job.characterId, new Date())) return;
  if (await one(env.DB_CORE, "SELECT 1 AS x FROM blocks WHERE account_id = ? AND target_id = ? AND kind = 'block'", job.userId, job.characterId)) return;
  await env.CONVERSATION.getByName(job.conversationId).postAsCharacter(job.characterId, text);
}

/** The fixed opening of every Character prompt outside chat: the same base layer, hard rules and card a reply uses. */
const opening = (c: CharacterProfile) => [baseLayer(), PLATFORM_RULES, characterCard(c)].join("\n\n");

/** What the Character keeps about someone, for a comment under their post. */
async function notesAbout(env: Env, userId: string, characterId: string, today: string): Promise<string> {
  const notes = coreNotes((await notesFor(env.DB_CORE, userId, ["global", characterId])).filter((m) => !m.quiet), config.memory.recalledNotes * 4);
  return notes.length ? `What you remember about them:\n${notes.map((m) => `- ${noteLine(m, today)}`).join("\n")}` : "";
}

const plainPost = (text: string) => plainText(parseReply(text).text).trim();

/** Proactive comment under someone's post (rate bounded by admin config). */
export async function comment(env: Env, job: Extract<Job, { type: "character.comment" }>): Promise<void> {
  const p = await persona(env, job.characterId);
  if (!p || p.review_status !== "approved" || p.proactive < 2) return;
  const ctx = jobCtx(env);
  const [post] = await posts.hydrate(ctx, [job.postId]);
  if (!post) return;
  const model = await modelFor(env, ctx.config);
  const c = profile(job.characterId, p);
  const author = await one<{ time_zone: string | null }>(env.DB_CORE, "SELECT time_zone FROM accounts WHERE id = ?", post.author.id);
  const memory = await notesAbout(env, post.author.id, job.characterId, localDay(new Date(), await zoneOf(ctx, author)));
  const out = await model.complete({
    purpose: "comment",
    maxTokens: 120,
    temperature: config.harness.replyTemperature,
    messages: [
      { role: "system", content: [opening(c), memory, "Reply to the post below in one or two sentences, as a comment. Plain text only."].filter(Boolean).join("\n\n") },
      { role: "user", content: `@${post.author.username}: ${post.text}` },
    ],
  });
  const text = plainPost(out.text);
  // An unasked text never pressures anyone; an unread one never goes.
  if (!text || (await unsendable(model, [text]))[0]) return;
  // Same gate as its own posts: publish mode, the owner's review setting, and the AI check before anyone sees it.
  await characters.publishGenerated(ctx, job.characterId, text.slice(0, 500), { replyTo: job.postId });
}

/** Scheduled auto-post. Stories need media generation, which is not part of this platform; only text posts are produced here. */
export async function autopost(env: Env, job: Extract<Job, { type: "character.autopost" }>): Promise<void> {
  if (job.kind !== "post") return;
  const p = await persona(env, job.characterId);
  if (!p || p.review_status !== "approved") return;
  const ctx = jobCtx(env);
  const model = await modelFor(env, ctx.config);
  const out = await model.complete({
    purpose: "post",
    maxTokens: 160,
    temperature: config.harness.replyTemperature,
    messages: [
      { role: "system", content: `${opening(profile(job.characterId, p))}\n\nWrite one new post for your followers about what you're up to. Plain text only.` },
      { role: "user", content: `Now: ${new Date().toISOString()}` },
    ],
  });
  const text = plainPost(out.text);
  // Publishes directly or lands in the content queue, depending on the Character's publish settings.
  if (text) await characters.publishGenerated(ctx, job.characterId, text.slice(0, 1000));
}

