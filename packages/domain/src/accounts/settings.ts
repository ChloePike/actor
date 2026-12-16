/** Account settings: content filters and NSFW display, username changes, deletion with an undo period, interests. */
import { HIDDEN_KINDS, type ContentPrefs, type HiddenKind, type NsfwDisplay } from "@app/contracts";
import { AppError, ageOn } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import { canConfigure } from "./index.ts";

const DAY = 86_400_000;

/** Under-age accounts (or ones without a birthday) never see NSFW, whatever they stored. */
export function nsfwDisplayOf(birthday: string | null, stored: NsfwDisplay, minAge: number, now: number): NsfwDisplay {
  if (!birthday || ageOn(birthday, new Date(now)) < minAge) return "hide";
  return stored;
}

export const nsfwAllowed = (birthday: string | null, minAge: number, now: number) => !!birthday && ageOn(birthday, new Date(now)) >= minAge;

const minNsfwAge = (ctx: Ctx) => ctx.config.get<number>("age.min_nsfw", CONFIG_DEFAULTS["age.min_nsfw"]);

/** Matching is case-insensitive on NFKC text, so full-width and half-width forms match each other. */
export const foldText = (s: string) => s.normalize("NFKC").toLowerCase();

function parseList(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

interface PrefsRow {
  birthday: string | null;
  nsfw_display: NsfwDisplay;
  muted_words: string;
  hidden_kinds: string;
  prefer_humans: number;
  not_interested_topics: string;
}

export async function contentPrefs(ctx: Ctx, accountId: string): Promise<ContentPrefs> {
  const [r, minAge] = await Promise.all([one<PrefsRow>(ctx.db.get("core"), "SELECT birthday, nsfw_display, muted_words, hidden_kinds, prefer_humans, not_interested_topics FROM accounts WHERE id = ?", accountId), minNsfwAge(ctx)]);
  if (!r) throw new AppError("not_found");
  return {
    nsfwDisplay: nsfwDisplayOf(r.birthday, r.nsfw_display, minAge, ctx.now),
    nsfwAllowed: nsfwAllowed(r.birthday, minAge, ctx.now),
    mutedWords: parseList(r.muted_words),
    hiddenKinds: parseList(r.hidden_kinds).filter((k): k is HiddenKind => (HIDDEN_KINDS as readonly string[]).includes(k)),
    preferHumans: !!r.prefer_humans,
    notInterestedTopics: parseList(r.not_interested_topics),
  };
}

/** Words are stored folded and de-duplicated; choosing anything but "hide" needs the NSFW age. */
export async function updateContentPrefs(ctx: Ctx, accountId: string, patch: Partial<Pick<ContentPrefs, "nsfwDisplay" | "mutedWords" | "hiddenKinds" | "preferHumans" | "notInterestedTopics">>): Promise<ContentPrefs> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (patch.nsfwDisplay !== undefined) {
    if (patch.nsfwDisplay !== "hide") {
      const [a, minAge] = await Promise.all([one<{ birthday: string | null }>(ctx.db.get("core"), "SELECT birthday FROM accounts WHERE id = ?", accountId), minNsfwAge(ctx)]);
      if (!nsfwAllowed(a?.birthday ?? null, minAge, ctx.now)) throw new AppError("age_restricted");
    }
    sets.push("nsfw_display = ?");
    vals.push(patch.nsfwDisplay);
  }
  if (patch.mutedWords !== undefined) {
    sets.push("muted_words = ?");
    vals.push(JSON.stringify([...new Set(patch.mutedWords.map((w) => foldText(w.trim())).filter(Boolean))]));
  }
  if (patch.hiddenKinds !== undefined) {
    sets.push("hidden_kinds = ?");
    vals.push(JSON.stringify([...new Set(patch.hiddenKinds)]));
  }
  if (patch.preferHumans !== undefined) sets.push("prefer_humans = ?"), vals.push(patch.preferHumans ? 1 : 0);
  if (patch.notInterestedTopics !== undefined) {
    // Topics are case-insensitive; the first spelling is kept, like followed topics.
    const seen = new Map<string, string>();
    for (const raw of patch.notInterestedTopics) {
      const tag = raw.replace(/^#/, "").normalize("NFKC").trim();
      if (tag && !seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
    }
    sets.push("not_interested_topics = ?");
    vals.push(JSON.stringify([...seen.values()]));
  }
  if (sets.length) await run(ctx.db.get("core"), `UPDATE accounts SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...vals, ctx.now, accountId);
  return contentPrefs(ctx, accountId);
}

/** What a viewer filters out of feeds, replies and notifications. Signed-out viewers have no verified age. */
export interface ContentFilter {
  nsfw: NsfwDisplay;
  words: string[];
  kinds: ReadonlySet<HiddenKind>;
}

/** Signed-out viewers see NSFW posts (user decision 2026-12-16); minors are hidden through their birthday */
const ANONYMOUS: ContentFilter = { nsfw: "show", words: [], kinds: new Set() };
const filters = new WeakMap<Ctx, Promise<ContentFilter>>();

/** The filter of an account; for the request's own viewer it is read once per request. */
export function contentFilter(ctx: Ctx, accountId: string | null = ctx.viewer?.id ?? null): Promise<ContentFilter> {
  if (!accountId) return Promise.resolve(ANONYMOUS);
  const own = accountId === ctx.viewer?.id;
  const cached = own ? filters.get(ctx) : undefined;
  if (cached) return cached;
  const p = contentPrefs(ctx, accountId).then((c) => ({ nsfw: c.nsfwDisplay, words: c.mutedWords, kinds: new Set(c.hiddenKinds) }), () => ANONYMOUS);
  if (own) filters.set(ctx, p);
  return p;
}

/** Whether text contains one of the muted words (stored folded) */
export function mutedText(f: ContentFilter, text: string): boolean {
  if (!f.words.length || !text) return false;
  const folded = foldText(text);
  return f.words.some((w) => folded.includes(w));
}

/** Whether a post is filtered out of the viewer's lists (not when opened directly, except NSFW for viewers who hide it) */
export function filteredPost(f: ContentFilter, p: { text: string; nsfw: boolean; byCharacter: boolean; video: boolean }): boolean {
  return (p.nsfw && f.nsfw === "hide") || (p.byCharacter && f.kinds.has("ai")) || (p.video && f.kinds.has("video")) || mutedText(f, p.text);
}

// ---------- Username ----------

/** When the username may change again; null = now. */
export function usernameChangeableAt(changedAt: number | null, days: number): number | null {
  return changedAt ? changedAt + days * DAY : null;
}

export const usernameChangeDays = (ctx: Ctx) => ctx.config.get<number>("account.username_change_days", CONFIG_DEFAULTS["account.username_change_days"]);

/** The first username is set at sign-up; later changes are limited to one per `account.username_change_days`. */
export async function changeUsername(ctx: Ctx, actorId: string, targetId: string, username: string): Promise<void> {
  if (!(await canConfigure(ctx, actorId, targetId))) throw new AppError("forbidden");
  const db = ctx.db.primary("core");
  const [a, days] = await Promise.all([one<{ username: string | null; username_changed_at: number | null }>(db, "SELECT username, username_changed_at FROM accounts WHERE id = ? AND status = 'active'", targetId), usernameChangeDays(ctx)]);
  if (!a) throw new AppError("not_found");
  if (a.username === username) return;
  const at = usernameChangeableAt(a.username_changed_at, days);
  if (at !== null && ctx.now < at) throw new AppError("username_change_too_soon");
  if (await one(db, "SELECT 1 FROM accounts WHERE username = ? AND id <> ?", username, targetId)) throw new AppError("conflict", "username taken");
  await run(db, "UPDATE accounts SET username = ?, username_changed_at = ?, updated_at = ? WHERE id = ?", username, ctx.now, ctx.now, targetId);
  await ctx.jobs.dispatchMany([{ type: "search.index", postId: `account:${targetId}` }, { type: "public.refresh", subject: "profile", id: targetId, dropName: a.username ?? undefined }]);
}

// ---------- Deletion ----------

/**
 * Starts the undo period (`account.delete_undo_days`): the profile and search drop the account at once, and the
 * deletion becomes final when the cron finds it due. Returns when that is.
 */
export async function scheduleDeletion(ctx: Ctx, accountId: string): Promise<number> {
  const days = await ctx.config.get<number>("account.delete_undo_days", CONFIG_DEFAULTS["account.delete_undo_days"]);
  const at = ctx.now + days * DAY;
  await run(ctx.db.primary("core"), "UPDATE accounts SET status = 'deleting', delete_after = ?, updated_at = ? WHERE id = ? AND status = 'active'", at, ctx.now, accountId);
  await ctx.jobs.dispatchMany([{ type: "search.index", postId: `account:${accountId}` }, { type: "public.refresh", subject: "profile", id: accountId }]);
  return at;
}

/** Undo within the period (signing in again, or the settings banner); false when there was nothing to undo. */
export async function cancelDeletion(ctx: Ctx, accountId: string): Promise<boolean> {
  const r = await run(
    ctx.db.primary("core"),
    "UPDATE accounts SET status = 'active', delete_after = NULL, updated_at = ? WHERE id = ? AND status = 'deleting' AND delete_after > ?",
    ctx.now,
    accountId,
    ctx.now,
  );
  if (!r.meta.changes) return false;
  await ctx.jobs.dispatch({ type: "search.index", postId: `account:${accountId}` });
  return true;
}

/** Accounts whose undo period is over, for the cron to hand to delete.account */
export async function dueDeletions(ctx: Ctx, limit: number): Promise<string[]> {
  const rows = await many<{ id: string }>(ctx.db.get("core"), "SELECT id FROM accounts INDEXED BY accounts_delete_due WHERE status = 'deleting' AND delete_after <= ? LIMIT ?", ctx.now, limit);
  return rows.map((r) => r.id);
}

// ---------- Interests (followed topics) ----------

/** Topics an account follows, picked at onboarding or followed on a topic page */
const MAX_INTERESTS = 100;

export async function interests(ctx: Ctx, accountId: string): Promise<string[]> {
  const rows = await many<{ tag: string }>(ctx.db.get("core"), "SELECT tag FROM account_interests WHERE account_id = ? ORDER BY created_at, tag LIMIT ?", accountId, MAX_INTERESTS);
  return rows.map((r) => r.tag);
}

/**
 * Replaces the account's topics. Newly picked ones go to the recommender as "interest" signals, which add the topic's
 * embedding to the interest vector, so a new account's For you has something to rank by before its first like.
 * topic_followers moves in the same batch.
 */
export async function setInterests(ctx: Ctx, accountId: string, tags: string[]): Promise<string[]> {
  const seen = new Map<string, string>();
  for (const raw of tags) {
    const tag = raw.replace(/^#/, "").normalize("NFKC").trim();
    if (tag && !seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
  }
  const next = [...seen.values()].slice(0, MAX_INTERESTS);
  const before = new Set((await interests(ctx, accountId)).map((t) => t.toLowerCase()));
  const db = ctx.db.get("core");
  await batch(db, [
    stmt(db, "UPDATE topic_followers SET n = MAX(n - 1, 0) WHERE tag IN (SELECT tag FROM account_interests WHERE account_id = ?)", accountId),
    stmt(db, "DELETE FROM account_interests WHERE account_id = ?", accountId),
    stmt(db, "INSERT INTO account_interests (account_id, tag, created_at) SELECT ?, value, ? FROM json_each(?)", accountId, ctx.now, JSON.stringify(next)),
    stmt(db, "INSERT INTO topic_followers (tag, n) SELECT value, 1 FROM json_each(?) WHERE true ON CONFLICT(tag) DO UPDATE SET n = n + 1", JSON.stringify(next)),
  ]);
  await ctx.jobs.dispatchMany(next.filter((t) => !before.has(t.toLowerCase())).map((id) => ({ type: "recommend.signal" as const, accountId, signal: "interest" as const, subject: "topic" as const, id })));
  return next;
}

/** Follow or unfollow one topic (topic page). A new follow is an "interest" signal, like a topic picked at onboarding. */
export async function followTopic(ctx: Ctx, accountId: string, tag: string, on: boolean): Promise<void> {
  const db = ctx.db.get("core");
  if (!on) {
    await batch(db, [
      stmt(db, "DELETE FROM account_interests WHERE account_id = ? AND tag = ?", accountId, tag),
      stmt(db, "UPDATE topic_followers SET n = MAX(n - 1, 0) WHERE tag = ? AND changes() = 1", tag),
    ]);
    return;
  }
  const count = await one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM account_interests WHERE account_id = ?", accountId);
  if ((count?.n ?? 0) >= MAX_INTERESTS) throw new AppError("topic_follow_limit");
  const [ins] = await batch(db, [
    stmt(db, "INSERT OR IGNORE INTO account_interests (account_id, tag, created_at) VALUES (?, ?, ?)", accountId, tag, ctx.now),
    stmt(db, "INSERT INTO topic_followers (tag, n) SELECT ?, 1 WHERE changes() = 1 ON CONFLICT(tag) DO UPDATE SET n = n + 1", tag),
  ]);
  if (ins?.meta.changes) await ctx.jobs.dispatch({ type: "recommend.signal", accountId, signal: "interest", subject: "topic", id: tag });
}

/** Followers of each tag (admin topic list) */
export async function topicFollowerCounts(ctx: Ctx, tags: string[]): Promise<Map<string, number>> {
  if (!tags.length) return new Map();
  const rows = await many<{ tag: string; n: number }>(ctx.db.get("core"), "SELECT tag, n FROM topic_followers WHERE tag IN (SELECT value FROM json_each(?))", JSON.stringify(tags));
  return new Map(rows.map((r) => [r.tag.toLowerCase(), r.n]));
}

/** Follower count of a topic and whether the viewer follows it */
export async function topicFollow(ctx: Ctx, tag: string, viewerId: string | null): Promise<{ followers: number; following: boolean }> {
  const r = await one<{ n: number | null; mine: number }>(
    ctx.db.get("core"),
    "SELECT (SELECT n FROM topic_followers WHERE tag = ?1) AS n, EXISTS (SELECT 1 FROM account_interests WHERE account_id = ?2 AND tag = ?1) AS mine",
    tag,
    viewerId ?? "",
  );
  return { followers: r?.n ?? 0, following: !!r?.mine };
}
