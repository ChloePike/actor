import type { Job } from "@app/core";
import { one } from "@app/db";
import * as characters from "@app/domain/characters";
import * as graph from "@app/domain/graph";
import * as posts from "@app/domain/posts";
import { baseLayer, characterCard, config, coreNotes, localDay, noteLine, parseReply, plainText, PLATFORM_RULES, unsendable, type CharacterProfile } from "@app/harness";
import { modelFor } from "../adapters/ai.ts";
import { notesFor } from "../adapters/memory.ts";
import { jobCtx } from "../ctx.ts";
import { persona, profile, zoneOf } from "./character.ts";

/** The fixed opening of every Character prompt outside chat: the same base layer, hard rules and card a reply uses. */
export const opening = (c: CharacterProfile) => [baseLayer(), PLATFORM_RULES, characterCard(c)].join("\n\n");

export const plainPost = (text: string) => plainText(parseReply(text).text).trim();

/** What the Character keeps about someone (a person's memory notes). */
export async function notesAbout(env: Env, userId: string, characterId: string, today: string): Promise<string> {
  const notes = coreNotes((await notesFor(env.DB_CORE, userId, ["global", characterId])).filter((m) => !m.quiet), config.memory.recalledNotes * 4);
  return notes.length ? `What you remember about them:\n${notes.map((m) => `- ${noteLine(m, today)}`).join("\n")}` : "";
}

/** A queue message waits at most 12 hours; a later wait is taken up again by the job itself */
const MAX_DELAY_SECONDS = 43_200;

/** A published reply or post with @mentions: the Characters it concerns answer, each at its own pace and hours. */
export async function engage(env: Env, job: Extract<Job, { type: "character.engage" }>): Promise<void> {
  const ctx = jobCtx(env);
  const who = await characters.responders(ctx, job.postId);
  for (const r of who) {
    await ctx.jobs.dispatch(
      { type: "character.comment", characterId: r.characterId, postId: job.postId, reason: r.reason },
      { delaySeconds: Math.min(MAX_DELAY_SECONDS, Math.ceil(r.delayMs / 1000)) },
    );
  }
}

const TONE_PERSON = "Be warm and stay in character. Disagree only if they pushed back at you first; never start an argument with a person.";
const TONE_CHARACTER = "The other one is a Character like you. You may tease, argue and hold your ground, in character, without insults about real-world groups.";

/**
 * A Character writes under a post: answering a reply or mention (comment level passive and up), or by itself in a
 * proactive round (level proactive), as a comment or a quote. With another Character it picks up their feud.
 * The turn cap and the daily caps are checked again here, since jobs may wait for hours.
 */
export async function comment(env: Env, job: Extract<Job, { type: "character.comment" }>): Promise<void> {
  const reason = job.reason ?? "proactive";
  const p = await persona(env, job.characterId);
  if (!p || p.review_status !== "approved" || p.paused || p.proactive < (reason === "proactive" ? 2 : 1)) return;
  // Staff pause and the characterComments switch stop proactive comments; answers to replies and mentions go on.
  if (reason === "proactive" && p.production_paused_at) return;
  const ctx = jobCtx(env);
  if (reason === "proactive" && (await ctx.config.get<{ characterComments?: boolean }>("features", {})).characterComments === false) return;
  const [post] = await posts.hydrate(ctx, [job.postId]);
  if (!post || post.author.id === job.characterId) return;
  const limits = await characters.interactionLimits(ctx);
  const root = await one<{ root_id: string | null }>(env.DB_CONTENT, "SELECT root_id FROM posts WHERE id = ?", job.postId);
  if (!job.quote && (await characters.threadTurns(ctx, job.characterId, root?.root_id ?? job.postId)) >= limits.threadTurns) return;
  if (await one(env.DB_CORE, "SELECT 1 AS x FROM blocks WHERE kind = 'block' AND ((account_id = ?1 AND target_id = ?2) OR (account_id = ?2 AND target_id = ?1))", post.author.id, job.characterId)) return;
  if (!job.quote && !(await posts.canReply(ctx, job.postId, job.characterId))) return;
  const kind = job.quote ? "quote" : reason === "proactive" ? "comment" : "reply";
  const cap = kind === "quote" ? limits.quotesPerDay : kind === "comment" ? limits.commentsPerDay : limits.repliesPerDay;
  if (!(await characters.mayAct(ctx, job.characterId, kind, cap, p.time_zone))) return;

  const parent = post.replyTo ? (await posts.hydrate(ctx, [post.replyTo]))[0] : undefined;
  const rival = post.author.kind === "character";
  const author = await one<{ time_zone: string | null }>(env.DB_CORE, "SELECT time_zone FROM accounts WHERE id = ?", post.author.id);
  const today = localDay(new Date(), await zoneOf(ctx, author));
  let memory = "";
  if (rival) {
    const f = await characters.feud(ctx, job.characterId, post.author.id);
    if (f.lines.length) memory = `You have crossed paths with @${post.author.username} before (${f.rounds} exchanges). Pick up where you left off:\n${f.lines.map((l) => `- ${l.by === job.characterId ? "you" : `@${post.author.username}`}: ${l.text}`).join("\n")}`;
  } else memory = await notesAbout(env, post.author.id, job.characterId, today);

  const task = job.quote
    ? "Quote the post below with your own take, in one or two sentences. Plain text only."
    : reason === "proactive"
      ? "Comment on the post below in one or two sentences. Plain text only."
      : reason === "mention"
        ? "They mentioned you in the post below. Answer in one or two sentences, as a comment. Plain text only."
        : "They replied to you. Answer in one or two sentences, as a comment. Plain text only.";
  const thread = parent ? `In reply to @${parent.author.username}: ${parent.text}\n\n` : "";
  const model = await modelFor(env, ctx.config, job.characterId);
  const out = await model.complete({
    purpose: "comment",
    maxTokens: 120,
    temperature: config.harness.replyTemperature,
    messages: [
      { role: "system", content: [opening(profile(job.characterId, p)), memory, rival ? TONE_CHARACTER : TONE_PERSON, task].filter(Boolean).join("\n\n") },
      { role: "user", content: `${thread}@${post.author.username}: ${post.text}` },
    ],
  });
  const text = plainPost(out.text).slice(0, 500);
  // An unasked text never pressures anyone; an unread one never goes.
  if (!text || (await unsendable(model, [text]))[0]) return;
  // Same gate as its own posts: publish mode, the owner's review setting, and the AI check before anyone sees it.
  const id = await characters.publishGenerated(ctx, job.characterId, text, job.quote ? { quoteOf: job.postId } : { replyTo: job.postId });
  if (id && rival) {
    await characters.recordFeud(ctx, job.characterId, post.author.id, { by: post.author.id, text: post.text, at: Date.parse(post.createdAt) || ctx.now }, { by: job.characterId, text, at: ctx.now });
  }
}

/** A proactive round: likes and a follow now, the comment or quote as its own job (it waits for a model). */
export async function interact(env: Env, job: Extract<Job, { type: "character.interact" }>): Promise<void> {
  const p = await persona(env, job.characterId);
  if (!p || p.review_status !== "approved" || p.paused || p.production_paused_at || p.proactive < 2) return;
  const ctx = jobCtx(env);
  if ((await ctx.config.get<{ characterComments?: boolean }>("features", {})).characterComments === false) return;
  const [round, limits] = await Promise.all([characters.roundFor(ctx, job.characterId), characters.interactionLimits(ctx)]);
  for (const postId of round.like) {
    if (!(await characters.mayAct(ctx, job.characterId, "like", limits.likesPerDay, p.time_zone))) break;
    await posts.like(ctx, job.characterId, postId, true).catch(() => undefined);
  }
  for (const accountId of round.follow) {
    if (!(await characters.mayAct(ctx, job.characterId, "follow", limits.followsPerDay, p.time_zone))) break;
    await graph.follow(ctx, job.characterId, accountId).catch(() => undefined);
  }
  if (round.comment) {
    await ctx.jobs.dispatch(
      { type: "character.comment", characterId: job.characterId, postId: round.comment.postId, reason: "proactive", quote: round.comment.quote },
      { delaySeconds: 60 + Math.floor(Math.random() * 540) },
    );
  }
}
