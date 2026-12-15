import type { Job } from "@app/core";
import * as characters from "@app/domain/characters";
import * as posts from "@app/domain/posts";
import { one } from "@app/db";
import { noMemory, workersAiLlm } from "../adapters/ai.ts";
import { jobCtx } from "../ctx.ts";

interface Persona {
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
    "SELECT a.display_name, a.owner_id, c.persona, c.nsfw, c.proactive, c.review_status, c.style, c.topics, c.appearance FROM accounts a JOIN characters c ON c.account_id = a.id WHERE a.id = ? AND a.status = 'active'",
    characterId,
  );
}

function systemPrompt(p: Persona, extra: string): string {
  const style = JSON.parse(p.style) as string[];
  const topics = JSON.parse(p.topics) as string[];
  return [
    `You are ${p.display_name}, an account on a social platform. Stay in character.`,
    p.persona,
    style.length ? `Speaking style: ${style.join(", ")}.` : "",
    topics.length ? `You like to talk about: ${topics.join(", ")}.` : "",
    p.appearance ? `Your appearance: ${p.appearance}` : "",
    "Write like a real person texting: short, natural, no lists, no stage directions.",
    extra,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function reply(env: Env, job: Extract<Job, { type: "character.reply" }>): Promise<void> {
  const p = await persona(env, job.characterId);
  if (!p || p.review_status !== "approved") return;
  const ctx = jobCtx(env);
  const convo = env.CONVERSATION.getByName(job.conversationId);
  const history = await convo.recent(30);
  const lastUser = [...history].reverse().find((m) => m.senderId !== job.characterId);
  const memories = lastUser ? await noMemory.recall({ characterId: job.characterId, userId: lastUser.senderId, query: lastUser.text, limit: 8 }) : [];
  const model = await ctx.config.get("ai.chat_model", "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  const llm = workersAiLlm(env, model);
  const { text } = await llm.complete({
    system: systemPrompt(p, memories.length ? `Things you remember about this person:\n${memories.map((m) => `- ${m.text}`).join("\n")}` : ""),
    messages: history.map((m) => ({ role: m.senderId === job.characterId ? ("assistant" as const) : ("user" as const), content: m.text })),
    nsfw: !!p.nsfw,
  });
  if (!text) return;
  await convo.postAsCharacter(job.characterId, text);
  if (lastUser) await noMemory.remember({ characterId: job.characterId, userId: lastUser.senderId, text: lastUser.text, source: "chat" });
}

/** Proactive comment under someone's post (rate bounded by admin config). */
export async function comment(env: Env, job: Extract<Job, { type: "character.comment" }>): Promise<void> {
  const p = await persona(env, job.characterId);
  if (!p || p.review_status !== "approved" || p.proactive < 2) return;
  const ctx = jobCtx(env);
  const [post] = await posts.hydrate(ctx, [job.postId]);
  if (!post) return;
  const llm = workersAiLlm(env, await ctx.config.get("ai.chat_model", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"));
  const { text } = await llm.complete({
    system: systemPrompt(p, "Reply to the post below in one or two sentences, as a comment."),
    messages: [{ role: "user", content: `@${post.author.username}: ${post.text}` }],
    maxTokens: 120,
  });
  if (text) await posts.create(ctx, p.owner_id, { authorId: job.characterId, text: text.slice(0, 500), media: [], nsfw: !!p.nsfw, replyTo: job.postId });
}

/** Scheduled auto-post. Stories need media generation, which is not part of this platform; only text posts are produced here. */
export async function autopost(env: Env, job: Extract<Job, { type: "character.autopost" }>): Promise<void> {
  if (job.kind !== "post") return;
  const p = await persona(env, job.characterId);
  if (!p || p.review_status !== "approved") return;
  const ctx = jobCtx(env);
  const llm = workersAiLlm(env, await ctx.config.get("ai.chat_model", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"));
  const { text } = await llm.complete({ system: systemPrompt(p, "Write one new post for your followers about what you're up to."), messages: [{ role: "user", content: `Now: ${new Date().toISOString()}` }], maxTokens: 160 });
  // Publishes directly or lands in the content queue, depending on the Character's publish settings.
  if (text) await characters.publishGenerated(ctx, job.characterId, text.slice(0, 1000));
}
