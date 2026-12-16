/**
 * Human review of AI blocks. A block of live content hides the item at once and waits in the console (Moderation > AI
 * blocks) as pending. A blocked upload's objects are moved to a private quarantine rather than deleted (the media.hold
 * job), and `held` records what the block changed. Staff confirm (the quarantined objects are deleted; the decision
 * stands and can still be appealed) or overturn (everything is put back, the takedown record is reversed and the
 * owner is told). An appeal reversal overturns the block the same way, an upheld appeal confirms it. Objects nobody
 * reviewed are deleted after moderation.quarantine_days, unless an open appeal still refers to them.
 */
import type { BlockStatus, ModerationBlockView, Page } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor } from "@app/core";
import { batch, many, one, placeholders, run, stmt } from "@app/db";
import * as chat from "../chat/index.ts";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as creation from "../creation/index.ts";
import { hlsPrefix } from "../stories/index.ts";
import { undoDecision } from "./appeals.ts";
import { SYSTEM_REPORTER } from "./index.ts";
import { noticeRecipient, type PenaltyRow } from "./penalties.ts";

const DAY = 86_400_000;

/** What an AI block changed, so an overturn can put back exactly that */
export interface Held {
  /** Objects moved to quarantine, and prefixes (HLS output) listed and moved with them */
  keys?: string[];
  prefixes?: string[];
  /** Objects already in the private bucket (an episode poster), moved to quarantine within it */
  privateKeys?: string[];
  /** The Story that claimed the upload, and Stories that reused it from the library (hidden, not deleted) */
  stories?: string[];
  /** Posts taken down, with the status each had */
  posts?: Array<{ id: string; status: string; replyTo: string | null }>;
  /** Accounts whose avatar or banner was the upload */
  avatars?: string[];
  banners?: string[];
  /** The chat message the image was taken out of (its Conversation object keeps it aside) */
  message?: { conversationId: string; messageId: string };
  /** The Character library row that left the library */
  asset?: Record<string, unknown>;
  /** Episode taken down for its poster frame */
  episode?: string;
  /** A picture from the AI creation tools that never reached its requester */
  generation?: { id: string; item: creation.StoredItem };
}

/** Labels whose content is never kept for review: it is deleted at once, as before review existed */
export const NOT_KEPT_LABELS: ReadonlySet<string> = new Set(["child_sexual_exploitation"]);
export const keptForReview = (labels: string[]) => !labels.some((l) => NOT_KEPT_LABELS.has(l));

interface BlockRow {
  id: string;
  subject: string;
  subject_id: string;
  owner_id: string | null;
  labels: string;
  scores: string | null;
  status: BlockStatus | null;
  penalty_id: string | null;
  held: string | null;
  objects: "held" | "restored" | "deleted" | null;
  reviewed_by: string | null;
  reviewed_at: number | null;
  created_at: number;
}

/** What the API still has to do in a Conversation object after an overturn */
export interface Restored {
  message: { conversationId: string; messageId: string; key: string } | null;
}

/** Console list, newest first; status null lists every block. Cursor = block id. */
export async function blocks(ctx: Ctx, status: BlockStatus | null, cursor: string | undefined, limit: number, label?: string): Promise<Page<ModerationBlockView>> {
  const c = decodeCursor(cursor);
  const where = [status ? "status = ?" : "", label ? "EXISTS (SELECT 1 FROM json_each(labels) WHERE value = ?)" : "", c ? "id < ?" : ""].filter(Boolean);
  const content = ctx.db.get("content");
  const rows = await many<BlockRow>(
    content,
    `SELECT * FROM moderation_blocks ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`,
    ...(status ? [status] : []),
    ...(label ? [label] : []),
    ...(c ? [c[0]] : []),
    limit + 1,
  );
  const page = rows.slice(0, limit);
  const keys = page.filter((b) => b.subject === "media").map((b) => b.subject_id);
  const ids = (subject: string) => page.filter((b) => b.subject === subject).map((b) => b.subject_id);
  const [kinds, texts] = await Promise.all([
    keys.length ? many<{ key: string; kind: string }>(content, `SELECT key, kind FROM media WHERE key IN (${placeholders(keys.length)})`, ...keys) : [],
    excerpts(ctx, ids("post"), ids("comment"), ids("character")),
  ]);
  const kindOf = new Map(kinds.map((k) => [k.key, k.kind]));
  const items = await Promise.all(page.map(async (b): Promise<ModerationBlockView> => ({
    id: b.id,
    subject: b.subject,
    subject_id: b.subject_id,
    owner_id: b.owner_id,
    labels: JSON.parse(b.labels) as string[],
    scores: b.scores ? (JSON.parse(b.scores) as Record<string, number>) : null,
    created_at: b.created_at,
    status: b.status,
    held: b.objects === "held",
    preview_url: await previewUrl(ctx, b, kindOf.get(b.subject_id)),
    excerpt: texts.get(`${b.subject}:${b.subject_id}`) ?? null,
    reviewed_by: b.reviewed_by,
    reviewed_at: b.reviewed_at,
  })));
  const last = page[page.length - 1];
  return { items, next: rows.length > limit && last ? encodeCursor([last.id]) : null };
}

async function previewUrl(ctx: Ctx, b: BlockRow, kind: string | undefined): Promise<string | null> {
  const held = b.held ? (JSON.parse(b.held) as Held) : null;
  if (held?.episode) {
    const poster = held.privateKeys?.[0];
    if (poster && b.objects === "held") return ctx.media.quarantineUrl(poster);
    return b.objects === "deleted" ? null : ctx.media.episodePosterUrl(held.episode);
  }
  if (b.subject !== "media" || !kind || (kind !== "image" && kind !== "video")) return null;
  // A video is shown by its poster frame, which is what the scan looked at
  const key = kind === "video" ? `${hlsPrefix(b.subject_id)}/poster.jpg` : b.subject_id;
  if (b.objects === "held") return ctx.media.quarantineUrl(key);
  if (b.objects === "restored") return ctx.media.publicUrl(key);
  return null;
}

/** The blocked text of post, comment and Character blocks on a page, keyed by "<subject>:<id>" */
async function excerpts(ctx: Ctx, postIds: string[], commentIds: string[], characterIds: string[]): Promise<Map<string, string>> {
  const content = ctx.db.get("content");
  const [p, c, ch] = await Promise.all([
    postIds.length ? many<{ id: string; text: string }>(content, `SELECT id, text FROM posts WHERE id IN (${placeholders(postIds.length)})`, ...postIds) : [],
    commentIds.length ? many<{ id: string; text: string }>(content, `SELECT id, text FROM episode_comments WHERE id IN (${placeholders(commentIds.length)})`, ...commentIds) : [],
    characterIds.length
      ? many<{ id: string; text: string }>(ctx.db.get("core"), `SELECT account_id AS id, substr(persona, 1, 500) AS text FROM characters WHERE account_id IN (${placeholders(characterIds.length)})`, ...characterIds)
      : [],
  ]);
  return new Map([...p.map((r) => [`post:${r.id}`, r.text] as const), ...c.map((r) => [`comment:${r.id}`, r.text] as const), ...ch.map((r) => [`character:${r.id}`, r.text] as const)]);
}

/** Objects of a block and where they belong now, for the media.hold job */
export async function heldObjects(ctx: Ctx, blockId: string): Promise<{ state: "held" | "restored" | "deleted"; keys: string[]; prefixes: string[]; privateKeys: string[] } | null> {
  const b = await one<Pick<BlockRow, "held" | "objects">>(ctx.db.primary("content"), "SELECT held, objects FROM moderation_blocks WHERE id = ?", blockId);
  if (!b?.objects || !b.held) return null;
  const h = JSON.parse(b.held) as Held;
  return { state: b.objects, keys: h.keys ?? [], prefixes: h.prefixes ?? [], privateKeys: h.privateKeys ?? [] };
}

/**
 * Staff decide a pending block. confirm: the decision stands (still appealable) and the quarantined objects are deleted
 * unless an appeal is open. overturn: the item comes back as if never blocked, the takedown record is reversed (an
 * open appeal on it is closed as reversed) and the owner is told.
 */
export async function reviewBlock(ctx: Ctx, staffId: string, blockId: string, action: "confirm" | "overturn"): Promise<Restored> {
  const content = ctx.db.primary("content");
  const b = await one<BlockRow>(content, "SELECT * FROM moderation_blocks WHERE id = ?", blockId);
  if (!b) throw new AppError("not_found");
  const claimed = await run(
    content,
    "UPDATE moderation_blocks SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'",
    action === "confirm" ? "confirmed" : "overturned",
    staffId,
    ctx.now,
    blockId,
  );
  if (!claimed.meta.changes) throw new AppError("conflict");
  await closeScanReports(ctx, b, action === "confirm" ? "actioned" : "dismissed");
  if (action === "confirm") {
    await dropObjects(ctx, b);
    return { message: null };
  }
  const core = ctx.db.primary("core");
  const p = b.penalty_id ? await one<PenaltyRow>(core, "SELECT * FROM account_penalties WHERE id = ?", b.penalty_id) : null;
  if (p) {
    await batch(core, [
      stmt(core, "UPDATE account_penalties SET reversed_at = ? WHERE id = ? AND reversed_at IS NULL", ctx.now, p.id),
      stmt(core, "UPDATE appeals SET status = 'reversed', decided_by = ?, decided_at = ? WHERE penalty_id = ? AND status = 'open'", staffId, ctx.now, p.id),
    ]);
    await undoDecision(ctx, p);
  }
  const restored = await restoreHeld(ctx, b);
  const held = b.held ? (JSON.parse(b.held) as Held) : null;
  if (p) await ctx.jobs.dispatch({ type: "notify", accountId: await noticeRecipient(ctx, p.account_id), kind: "content_restored", actorId: "", subjectId: p.id });
  else if (held?.generation && b.owner_id) await ctx.jobs.dispatch({ type: "notify", accountId: b.owner_id, kind: "ai_images_restored", actorId: "", subjectId: held.generation.id });
  return restored;
}

/**
 * An appeal on a takedown was decided (appeals.decideAppeal; the record is already reversed and undone on reversal):
 * the block that wrote the record follows. Reversed: overturned and put back. Upheld: confirmed, objects deleted.
 */
export async function appealDecided(ctx: Ctx, staffId: string, penaltyId: string, outcome: "upheld" | "reversed"): Promise<Restored> {
  const content = ctx.db.primary("content");
  const b = await one<BlockRow>(content, "SELECT * FROM moderation_blocks INDEXED BY moderation_blocks_penalty WHERE penalty_id = ?", penaltyId);
  if (!b) return { message: null };
  if (outcome === "upheld") {
    // The appeal is closed by now, so the objects can go
    await run(content, "UPDATE moderation_blocks SET status = 'confirmed', reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'", staffId, ctx.now, b.id);
    if (b.status !== "overturned") await dropObjects(ctx, b);
    return { message: null };
  }
  const claimed = await run(content, "UPDATE moderation_blocks SET status = 'overturned', reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status IN ('pending', 'confirmed')", staffId, ctx.now, b.id);
  if (!claimed.meta.changes) return { message: null };
  await closeScanReports(ctx, b, "dismissed");
  return restoreHeld(ctx, b);
}

/** The AI scan files post, comment and episode blocks as reports too; a review closes them (nobody to notify). */
async function closeScanReports(ctx: Ctx, b: BlockRow, status: "actioned" | "dismissed"): Promise<void> {
  const held = b.held ? (JSON.parse(b.held) as Held) : null;
  const subject = held?.episode ? "episode" : b.subject === "post" || b.subject === "comment" ? b.subject : null;
  if (!subject) return;
  await run(
    ctx.db.primary("content"),
    "UPDATE reports SET status = ?, resolved_by = ?, resolved_at = ? WHERE subject = ? AND subject_id = ? AND status = 'open' AND reporter_id = ?",
    status,
    ctx.viewer?.id ?? null,
    ctx.now,
    subject,
    held?.episode ?? b.subject_id,
    SYSTEM_REPORTER,
  );
}

/** Quarantined objects go, unless an open appeal on the block's takedown may still bring them back. */
async function dropObjects(ctx: Ctx, b: BlockRow): Promise<void> {
  if (b.objects !== "held") return;
  if (b.penalty_id && (await one(ctx.db.primary("core"), "SELECT 1 AS x FROM appeals WHERE penalty_id = ? AND status = 'open'", b.penalty_id))) return;
  await setObjects(ctx, b.id, "deleted");
}

async function setObjects(ctx: Ctx, blockId: string, state: "restored" | "deleted"): Promise<void> {
  const r = await run(ctx.db.primary("content"), "UPDATE moderation_blocks SET objects = ? WHERE id = ? AND objects = 'held'", state, blockId);
  if (r.meta.changes) await ctx.jobs.dispatch({ type: "media.hold", blockId });
}

/**
 * Puts back what the block changed. Objects already deleted cannot come back, and then neither do the items that
 * showed them (the record is still reversed by the caller); an upload whose row is gone (its Story expired, its
 * account was deleted) is not brought back either.
 */
async function restoreHeld(ctx: Ctx, b: BlockRow): Promise<Restored> {
  const h = b.held ? (JSON.parse(b.held) as Held) : null;
  if (!h) return { message: null };
  const content = ctx.db.primary("content");
  if (h.episode) {
    // A poster deleted meanwhile cannot come back: the episode returns without one
    const gone = !!h.privateKeys?.length && b.objects !== "held";
    await run(content, `UPDATE episodes SET poster_moderation = 'ok'${gone ? ", poster_key = NULL" : ""} WHERE id = ? AND poster_moderation = 'blocked'`, h.episode);
    if (!gone && h.privateKeys?.length) await setObjects(ctx, b.id, "restored");
  }
  if (!h.keys?.length) return { message: null };
  if (b.objects !== "held") return { message: null };
  const key = b.subject_id;
  const r = await run(content, "UPDATE media SET moderation = 'ok' WHERE key = ? AND moderation = 'blocked'", key);
  if (!r.meta.changes) {
    await setObjects(ctx, b.id, "deleted");
    return { message: null };
  }
  await setObjects(ctx, b.id, "restored");
  const posts = h.posts ?? [];
  const stories = h.stories ?? [];
  await batch(content, [
    ...posts.flatMap((p) => [
      stmt(content, "UPDATE posts SET status = ?, updated_at = ? WHERE id = ? AND status = 'removed'", p.status, ctx.now, p.id),
      // A reply counts toward its parent only while published; the takedown lowered the count in D1, so does this
      ...(p.status === "published" && p.replyTo ? [stmt(content, "UPDATE posts SET replies = replies + 1 WHERE id = ? AND changes() = 1", p.replyTo)] : []),
    ]),
    ...(stories.length ? [stmt(content, `UPDATE stories SET removed_at = NULL WHERE id IN (${placeholders(stories.length)}) AND removed_at IS NOT NULL`, ...stories)] : []),
  ]);
  const core = ctx.db.primary("core");
  for (const [col, ids] of [["avatar_key", h.avatars ?? []], ["banner_key", h.banners ?? []]] as const) {
    if (ids.length) await run(core, `UPDATE accounts SET ${col} = ? WHERE id IN (${placeholders(ids.length)}) AND ${col} IS NULL`, key, ...ids);
  }
  if (h.asset) await chat.restoreAsset(ctx, h.asset);
  if (h.generation) await creation.restorePicture(ctx, h.generation.id, h.generation.item);
  if (posts.length) {
    await ctx.jobs.dispatchMany(posts.flatMap((p) => [{ type: "search.index" as const, postId: p.id }, { type: "recommend.index" as const, subject: "post" as const, id: p.id }, { type: "public.refresh" as const, subject: "post" as const, id: p.id }]));
  }
  return { message: h.message ? { ...h.message, key } : null };
}

/**
 * Cron: objects held longer than moderation.quarantine_days are deleted, reviewed or not, except while an open appeal
 * refers to their takedown. One page per run.
 */
export async function expireQuarantine(ctx: Ctx, limit = 100): Promise<number> {
  const days = await ctx.config.get<number>("moderation.quarantine_days", CONFIG_DEFAULTS["moderation.quarantine_days"]);
  const content = ctx.db.primary("content");
  const rows = await many<{ id: string; penalty_id: string | null }>(
    content,
    "SELECT id, penalty_id FROM moderation_blocks INDEXED BY moderation_blocks_held WHERE objects = 'held' AND created_at < ? ORDER BY created_at LIMIT ?",
    ctx.now - days * DAY,
    limit,
  );
  const penalties = rows.flatMap((r) => (r.penalty_id ? [r.penalty_id] : []));
  const appealed = penalties.length
    ? new Set((await many<{ penalty_id: string }>(ctx.db.primary("core"), `SELECT penalty_id FROM appeals WHERE status = 'open' AND penalty_id IN (${placeholders(penalties.length)})`, ...penalties)).map((r) => r.penalty_id))
    : new Set<string>();
  const due = rows.filter((r) => !r.penalty_id || !appealed.has(r.penalty_id)).map((r) => r.id);
  if (!due.length) return 0;
  await run(content, `UPDATE moderation_blocks SET objects = 'deleted' WHERE id IN (${placeholders(due.length)}) AND objects = 'held'`, ...due);
  await ctx.jobs.dispatchMany(due.map((blockId) => ({ type: "media.hold" as const, blockId })));
  return due.length;
}
