/**
 * Auto-interaction (functional spec, Character comment interactions): who answers a published post or reply, the
 * proactive rounds (likes, follows, comments, quotes), feuds between Characters, and the daily caps that bound what
 * a Character spends on models.
 *
 * Loop guards: a Character answers at most `threadTurns` times in one thread; it answers another Character only by
 * chance, and the chance shrinks with every turn it already took there; every kind of action has a daily cap.
 * With people it never starts an argument: it answers only their replies to it and their @mentions, and stops once
 * either side blocked the other.
 */
import type { TierEntitlements } from "@app/contracts";
import { many, one, run } from "@app/db";
import { effectiveTier, INITIATE_DEFAULTS, INTERACTION_DEFAULTS, type InitiateSettings, type InteractionLimits } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as graph from "../graph/index.ts";
import { quietUntil } from "../push/index.ts";
import { clockAt, dueInSlot, hash, intoWindow, untilOpen, type Window } from "./schedule.ts";

export async function interactionLimits(ctx: Ctx): Promise<InteractionLimits> {
  return { ...INTERACTION_DEFAULTS, ...(await ctx.config.get<Partial<InteractionLimits>>("character.interaction", {})) };
}

export type ActionKind = "comment" | "reply" | "like" | "follow" | "quote" | "dm" | "image" | "video";

/** Counts one action against today's cap (the Character's local day); false when the cap is reached. */
export async function mayAct(ctx: Ctx, characterId: string, kind: ActionKind, cap: number, timeZone = "UTC"): Promise<boolean> {
  if (cap <= 0) return false;
  const r = await run(
    ctx.db.primary("core"),
    "INSERT INTO character_actions (character_id, day, kind, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT (character_id, day, kind) DO UPDATE SET n = n + 1 WHERE n < ?4",
    characterId,
    clockAt(timeZone, ctx.now).day,
    kind,
    cap,
  );
  return r.meta.changes > 0;
}

interface ActorRow {
  id: string;
  username: string | null;
  proactive: number;
  time_zone: string;
  active_from: number;
  active_to: number;
}

const ACTIVE = `a.kind = 'character' AND a.status = 'active' AND a.only_me = 0 AND COALESCE(a.publish_mode, 'self') = 'self'
  AND c.review_status = 'approved' AND c.paused = 0 AND c.slot_paused = 0`;

const windowOf = (r: { time_zone: string; active_from: number; active_to: number }): Window => ({ timeZone: r.time_zone, from: r.active_from, to: r.active_to });

export interface Responder {
  characterId: string;
  reason: "reply" | "mention";
  /** Wait this long: until its active hours open, plus a human pause */
  delayMs: number;
}

const MENTION = /(?:^|[^\w@])@([A-Za-z0-9_]{1,30})/g;

/** Turns the Character already took in the thread (published or waiting for the AI check) */
export async function threadTurns(ctx: Ctx, characterId: string, rootId: string): Promise<number> {
  const r = await one<{ n: number }>(
    ctx.db.get("content"),
    "SELECT COUNT(*) AS n FROM posts WHERE root_id = ? AND author_id = ? AND status IN ('published', 'draft', 'scheduled')",
    rootId,
    characterId,
  );
  return r?.n ?? 0;
}

async function blockedEither(ctx: Ctx, a: string, b: string): Promise<boolean> {
  return !!(await one(
    ctx.db.get("core"),
    "SELECT 1 AS x FROM blocks WHERE kind = 'block' AND ((account_id = ?1 AND target_id = ?2) OR (account_id = ?2 AND target_id = ?1))",
    a,
    b,
  ));
}

/**
 * The Characters that answer a post just published: the author of the post it replies to, and the Characters it
 * @mentions, each at comment level passive or above. Their daily reply cap is counted when the comment is written.
 */
export async function responders(ctx: Ctx, postId: string, rng: () => number = Math.random): Promise<Responder[]> {
  const content = ctx.db.get("content");
  const p = await one<{ author_id: string; reply_to: string | null; root_id: string | null; text: string; status: string }>(
    content,
    "SELECT author_id, reply_to, root_id, text, status FROM posts WHERE id = ?",
    postId,
  );
  if (!p || p.status !== "published") return [];
  const parent = p.reply_to ? await one<{ author_id: string }>(content, "SELECT author_id FROM posts WHERE id = ?", p.reply_to) : null;
  const names = [...new Set([...p.text.matchAll(MENTION)].map((m) => m[1]!.toLowerCase()))].slice(0, 5);
  if (!parent && !names.length) return [];
  const core = ctx.db.get("core");
  const rows = await many<ActorRow>(
    core,
    `SELECT a.id, a.username, c.proactive, c.time_zone, c.active_from, c.active_to FROM accounts a JOIN characters c ON c.account_id = a.id
      WHERE (a.id = ? OR a.username IN (SELECT value FROM json_each(?))) AND ${ACTIVE} AND c.proactive >= 1`,
    parent?.author_id ?? "",
    JSON.stringify(names),
  );
  const author = await one<{ kind: string }>(core, "SELECT kind FROM accounts WHERE id = ?", p.author_id);
  const limits = await interactionLimits(ctx);
  const root = p.root_id ?? postId;
  const out: Responder[] = [];
  for (const r of rows) {
    if (r.id === p.author_id || (await blockedEither(ctx, r.id, p.author_id))) continue;
    const turns = await threadTurns(ctx, r.id, root);
    if (turns >= limits.threadTurns) continue;
    if (author?.kind === "character" && rng() >= limits.characterReplyChance ** (turns + 1)) continue;
    const pause = (1 + Math.floor(rng() * 8)) * 60_000;
    out.push({ characterId: r.id, reason: r.id === parent?.author_id ? "reply" : "mention", delayMs: untilOpen(windowOf(r), ctx.now) + pause });
  }
  return out;
}

export interface FeudLine {
  by: string;
  text: string;
  at: number;
}

const FEUD_LINES = 8;

export async function feud(ctx: Ctx, characterId: string, opponentId: string): Promise<{ lines: FeudLine[]; rounds: number }> {
  const r = await one<{ lines: string; rounds: number }>(ctx.db.get("core"), "SELECT lines, rounds FROM character_feuds WHERE character_id = ? AND opponent_id = ?", characterId, opponentId);
  return r ? { lines: JSON.parse(r.lines) as FeudLine[], rounds: r.rounds } : { lines: [], rounds: 0 };
}

/** One exchange between two Characters, remembered by both: what the other said, then the answer. */
export async function recordFeud(ctx: Ctx, a: string, b: string, said: FeudLine, answer: FeudLine): Promise<void> {
  const core = ctx.db.primary("core");
  for (const [me, other] of [[a, b], [b, a]] as const) {
    const cur = await feud(ctx, me, other);
    const lines = [...cur.lines.filter((l) => l.at !== said.at || l.by !== said.by), said, answer].map((l) => ({ ...l, text: l.text.slice(0, 280) })).slice(-FEUD_LINES);
    await run(
      core,
      `INSERT INTO character_feuds (character_id, opponent_id, lines, rounds, updated_at) VALUES (?1, ?2, ?3, 1, ?4)
       ON CONFLICT (character_id, opponent_id) DO UPDATE SET lines = excluded.lines, rounds = rounds + 1, updated_at = excluded.updated_at`,
      me,
      other,
      JSON.stringify(lines),
      ctx.now,
    );
  }
}

export interface Round {
  like: string[];
  follow: string[];
  comment: { postId: string; quote: boolean } | null;
}

const ROUND_LIKES = 3;

/**
 * One proactive round: a few posts to like, a Character to follow, one post to comment on or quote. Candidates are
 * the last day's posts of accounts it follows and of trending authors, that it may see and has not answered or liked.
 */
export async function roundFor(ctx: Ctx, characterId: string, rng: () => number = Math.random): Promise<Round> {
  const core = ctx.db.get("core");
  const content = ctx.db.get("content");
  const me = await one<{ nsfw: number }>(core, "SELECT nsfw FROM characters WHERE account_id = ?", characterId);
  const followed = await many<{ followee_id: string }>(core, "SELECT followee_id FROM follows WHERE follower_id = ? ORDER BY created_at DESC LIMIT 200", characterId);
  const since = ctx.now - 86_400_000;
  const [fromFollowed, trending] = await Promise.all([
    followed.length
      ? many<{ id: string; author_id: string; nsfw: number }>(
          content,
          "SELECT id, author_id, nsfw FROM posts WHERE author_id IN (SELECT value FROM json_each(?)) AND status = 'published' AND kind IN ('post', 'quote') AND created_at > ? ORDER BY created_at DESC LIMIT 30",
          JSON.stringify(followed.map((f) => f.followee_id)),
          since,
        )
      : Promise.resolve([]),
    many<{ id: string; author_id: string; nsfw: number }>(
      content,
      "SELECT id, author_id, nsfw FROM posts WHERE status = 'published' AND kind = 'post' AND author_private = 0 AND created_at > ? ORDER BY score DESC LIMIT 30",
      since,
    ),
  ]);
  const seen = new Set<string>();
  let posts = [...fromFollowed, ...trending].filter((p) => p.author_id !== characterId && (!p.nsfw || me?.nsfw) && !seen.has(p.id) && seen.add(p.id));
  if (!posts.length) return { like: [], follow: [], comment: null };
  const ids = JSON.stringify(posts.map((p) => p.id));
  const [liked, answered, vis] = await Promise.all([
    many<{ post_id: string }>(content, "SELECT post_id FROM likes WHERE account_id = ? AND post_id IN (SELECT value FROM json_each(?))", characterId, ids),
    many<{ reply_to: string }>(content, "SELECT reply_to FROM posts WHERE author_id = ? AND reply_to IN (SELECT value FROM json_each(?))", characterId, ids),
    graph.visibility(ctx, posts.map((p) => p.author_id), characterId),
  ]);
  posts = posts.filter((p) => !vis.hidden.has(p.author_id) && !vis.filtered.has(p.author_id));
  const likedSet = new Set(liked.map((l) => l.post_id));
  const answeredSet = new Set(answered.map((a) => a.reply_to));
  const shuffled = posts.map((p) => ({ p, k: rng() })).sort((a, b) => a.k - b.k).map((x) => x.p);
  const authors = await many<{ id: string; kind: string }>(core, "SELECT id, kind FROM accounts WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify([...new Set(posts.map((p) => p.author_id))]));
  const characters = new Set(authors.filter((a) => a.kind === "character").map((a) => a.id));
  const following = new Set(followed.map((f) => f.followee_id));
  const target = shuffled.find((p) => !answeredSet.has(p.id));
  return {
    like: shuffled.filter((p) => !likedSet.has(p.id)).slice(0, ROUND_LIKES).map((p) => p.id),
    // Characters follow each other; people are followed only by people.
    follow: [...new Set(shuffled.filter((p) => characters.has(p.author_id) && !following.has(p.author_id)).map((p) => p.author_id))].slice(0, 1),
    comment: target ? { postId: target.id, quote: characters.has(target.author_id) && rng() < 0.2 } : null,
  };
}

interface RoundRow {
  account_id: string;
  time_zone: string;
  active_from: number;
  active_to: number;
  proactive: number;
  initiate: number;
  tier: number;
  verified: string | null;
}

/**
 * Characters due this 10-minute slot: a proactive round (comment level proactive, allowed by the owner's tier, a
 * chance per slot) and initiated messages (once an hour), both only inside their active hours.
 */
export async function dueRounds(ctx: Ctx, rng: () => number = Math.random): Promise<{ interact: string[]; initiate: string[] }> {
  const rows = await many<RoundRow>(
    ctx.db.get("core"),
    `SELECT c.account_id, c.time_zone, c.active_from, c.active_to, c.proactive, c.initiate, o.tier, o.verified
       FROM characters c JOIN accounts a ON a.id = c.account_id JOIN accounts o ON o.id = a.owner_id
      WHERE ${ACTIVE} AND (c.proactive = 2 OR c.initiate = 1) LIMIT 1000`,
  );
  const [tiers, rate] = await Promise.all([ctx.config.get<Record<string, TierEntitlements>>("tiers", {}), ctx.config.get<number>("character.proactive_comment_rate", 0.15)]);
  const interact: string[] = [];
  const initiate: string[] = [];
  for (const r of rows) {
    const w = windowOf(r);
    if (intoWindow(w, ctx.now) === null) continue;
    if (r.proactive === 2 && tiers[String(effectiveTier(r.tier, r.verified))]?.proactiveComments && rng() < rate) interact.push(r.account_id);
    if (r.initiate && dueInSlot(w, ctx.now, Math.floor((((r.active_to - r.active_from + 24) % 24) || 24)), hash(r.account_id))) initiate.push(r.account_id);
  }
  return { interact, initiate };
}

export async function initiateSettings(ctx: Ctx): Promise<InitiateSettings> {
  const s = await ctx.config.get<Partial<InitiateSettings>>("character.initiate", {});
  return { ...INITIATE_DEFAULTS, ...s, gapHours: { ...INITIATE_DEFAULTS.gapHours, ...s.gapHours } };
}

export interface InitiateTarget {
  userId: string;
  conversationId: string;
  timeZone: string | null;
  initiatedAt: number | null;
}

/**
 * People the Character may text first now: they chatted with it lately, let Characters text first, are outside the
 * quiet hours they set, have not blocked or muted it, nothing else is waiting to be sent to them (a night's first
 * text, a crisis check-in), and neither they nor it wrote within their frequency's gap.
 */
export async function initiateTargets(ctx: Ctx, characterId: string): Promise<InitiateTarget[]> {
  const s = await initiateSettings(ctx);
  const h = 3600_000;
  const rows = await many<{ user_id: string; conversation_id: string; time_zone: string | null; initiated_at: number | null; quiet_start: number | null; quiet_end: number | null }>(
    ctx.db.get("core"),
    `SELECT r.user_id, r.conversation_id, u.time_zone, r.initiated_at, u.quiet_start, u.quiet_end FROM relationships r JOIN accounts u ON u.id = r.user_id
      WHERE r.character_id = ?1 AND r.last_user_message_at > ?2 AND r.conversation_id IS NOT NULL
        AND u.status = 'active' AND u.text_first = 1 AND r.first_text IS NULL AND r.check_in_from IS NULL
        AND MAX(COALESCE(r.initiated_at, 0), r.last_user_message_at) < ?3 - CASE u.text_first_rate WHEN 'low' THEN ?4 WHEN 'often' THEN ?6 ELSE ?5 END
        AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.account_id = r.user_id AND b.target_id = ?1)
      ORDER BY r.last_user_message_at DESC LIMIT ?7`,
    characterId,
    ctx.now - s.recentDays * 24 * h,
    ctx.now,
    s.gapHours.low * h,
    s.gapHours.normal * h,
    s.gapHours.often * h,
    s.perRun,
  );
  // Nobody is texted during the quiet hours they set for notifications.
  const quiet = (r: (typeof rows)[number]) => r.quiet_start !== null && r.quiet_end !== null && r.quiet_start !== r.quiet_end && quietUntil(ctx.now, r.time_zone ?? "UTC", r.quiet_start, r.quiet_end) !== null;
  return rows.filter((r) => !quiet(r)).map((r) => ({ userId: r.user_id, conversationId: r.conversation_id, timeZone: r.time_zone, initiatedAt: r.initiated_at }));
}

/** Takes the pair for this text, so a redelivered job or a parallel run cannot text them twice. */
export async function claimInitiate(ctx: Ctx, characterId: string, t: InitiateTarget): Promise<boolean> {
  const r = await run(
    ctx.db.primary("core"),
    "UPDATE relationships SET initiated_at = ? WHERE user_id = ? AND character_id = ? AND initiated_at IS ?",
    ctx.now,
    t.userId,
    characterId,
    t.initiatedAt,
  );
  return r.meta.changes > 0;
}
