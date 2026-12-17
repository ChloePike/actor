/**
 * The D1 side of chat: who may message whom (privacy, message requests) and a Character's asset library. Messages
 * and membership live in the Conversation Durable Objects; the Worker layer calls these before and around them.
 */
import type { AssetPrices, CharacterAssetView, DmPolicy, MentionPolicy, MessagingPrivacy, Page } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { many, one, placeholders, run } from "@app/db";
import * as accounts from "../accounts/index.ts";
import * as commerce from "../commerce/index.ts";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import * as creator from "../creator/index.ts";
import type { Ctx } from "../context.ts";
import * as media from "../media/index.ts";
import * as stories from "../stories/index.ts";

export async function privacy(ctx: Ctx, accountId: string): Promise<MessagingPrivacy> {
  const r = await one<{ dm_policy: DmPolicy; mention_policy: MentionPolicy; show_online: number; read_receipts: number }>(
    ctx.db.get("core"),
    "SELECT dm_policy, mention_policy, show_online, read_receipts FROM accounts WHERE id = ?",
    accountId,
  );
  if (!r) throw new AppError("not_found");
  return { dmPolicy: r.dm_policy, mentionPolicy: r.mention_policy, showOnline: !!r.show_online, readReceipts: !!r.read_receipts };
}

export async function setPrivacy(ctx: Ctx, actorId: string, accountId: string, patch: Partial<MessagingPrivacy>): Promise<MessagingPrivacy> {
  if (!(await accounts.canConfigure(ctx, actorId, accountId))) throw new AppError("forbidden");
  const cur = await privacy(ctx, accountId);
  const next = { ...cur, ...patch };
  await run(
    ctx.db.get("core"),
    "UPDATE accounts SET dm_policy = ?, mention_policy = ?, show_online = ?, read_receipts = ?, updated_at = ? WHERE id = ?",
    next.dmPolicy, next.mentionPolicy, next.showOnline ? 1 : 0, next.readReceipts ? 1 : 0, ctx.now, accountId,
  );
  return next;
}

/** Accounts among `ids` that turned read receipts off: they neither show their reads nor see others'. */
export async function receiptsOff(ctx: Ctx, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await many<{ id: string }>(ctx.db.get("core"), `SELECT id FROM accounts WHERE id IN (${placeholders(ids.length)}) AND read_receipts = 0`, ...ids);
  return new Set(rows.map((r) => r.id));
}

/** What a member sees of the others' reads: nothing with its own receipts off, and nothing of members who turned theirs off. */
export function visibleReads(readUpTo: Record<string, number>, viewerId: string, off: Set<string>): Record<string, number> {
  if (off.has(viewerId)) return viewerId in readUpTo ? { [viewerId]: readUpTo[viewerId]! } : {};
  return Object.fromEntries(Object.entries(readUpTo).filter(([id]) => id === viewerId || !off.has(id)));
}

/** Whether either side blocked the other, for chats that already exist (a new chat goes through admit). */
export async function blockedBetween(ctx: Ctx, a: string, b: string): Promise<boolean> {
  return !!(await one(
    ctx.db.get("core"),
    "SELECT 1 AS x FROM blocks WHERE kind = 'block' AND ((account_id = ? AND target_id = ?) OR (account_id = ? AND target_id = ?)) LIMIT 1",
    a, b, b, a,
  ));
}

/**
 * Media of a message being forwarded. The forward carries the same objects (no copy), so only media that is safe to
 * show in another chat goes: images and transcoded videos that are not blocked. Voice messages are never
 * scanned, and a Character's library assets are paid per fan, so neither can be forwarded (not_forwardable).
 */
export async function assertForwardableMedia(ctx: Ctx, keys: string[]): Promise<void> {
  const uniq = [...new Set(keys)];
  if (!uniq.length) return;
  const rows = await many<{ key: string }>(
    ctx.db.get("content"),
    `SELECT key FROM media WHERE key IN (${placeholders(uniq.length)}) AND (moderation IS NULL OR moderation = 'ok') AND status = 'ready' AND kind IN ('image', 'video') AND (ref IS NULL OR ref NOT LIKE 'asset:%')`,
    ...uniq,
  );
  if (rows.length !== uniq.length) throw new AppError("not_forwardable");
}

/** Whether each account shows its online status; missing accounts read as hidden. */
export async function showsOnline(ctx: Ctx, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await many<{ id: string }>(ctx.db.get("core"), `SELECT id FROM accounts WHERE id IN (${placeholders(ids.length)}) AND show_online = 1`, ...ids);
  return new Set(rows.map((r) => r.id));
}

export interface Admitted {
  id: string;
  kind: "human" | "character";
  /** The chat lands in their message requests: a person who does not follow the sender */
  request: boolean;
}

/**
 * Whether `senderId` may start a chat with (or add to a group) each of `ids`, and whether it reaches them as a message
 * request. Refused for an inactive account (not_found), one that blocked the sender (forbidden), or one whose "who can
 * message me" setting leaves the sender out (dm_closed). Accounts that follow the sender always get it in their inbox;
 * Characters exist to be talked to, so they never get requests.
 */
export async function admit(ctx: Ctx, senderId: string, ids: string[]): Promise<Admitted[]> {
  const uniq = [...new Set(ids)].filter((id) => id !== senderId);
  if (!uniq.length) return [];
  const db = ctx.db.get("core");
  const ph = placeholders(uniq.length);
  const [rows, follows, blocks] = await Promise.all([
    many<{ id: string; kind: "human" | "character"; dm_policy: DmPolicy }>(db, `SELECT id, kind, dm_policy FROM accounts WHERE id IN (${ph}) AND status = 'active'`, ...uniq),
    many<{ follower_id: string }>(db, `SELECT follower_id FROM follows WHERE followee_id = ? AND follower_id IN (${ph})`, senderId, ...uniq),
    many<{ account_id: string }>(db, `SELECT account_id FROM blocks WHERE target_id = ? AND kind = 'block' AND account_id IN (${ph})`, senderId, ...uniq),
  ]);
  if (rows.length !== uniq.length) throw new AppError("not_found");
  if (blocks.length) throw new AppError("forbidden");
  const following = new Set(follows.map((f) => f.follower_id));
  return rows.map((r) => {
    const followed = following.has(r.id);
    if (r.dm_policy === "nobody" || (r.dm_policy === "following" && !followed)) throw new AppError("dm_closed", undefined, { accountId: r.id });
    return { id: r.id, kind: r.kind, request: r.kind === "human" && !followed };
  });
}

// ---------- Character asset library ----------

const assetRef = (characterId: string) => `asset:${characterId}`;

interface AssetRow {
  id: string;
  character_id: string;
  media_key: string;
  kind: "image" | "video";
  width: number;
  height: number;
  duration_ms: number;
  tags: string;
  created_at: number;
}

/** Tags as stored: lowercase, deduplicated, single spaces inside a tag folded. */
export function normalizeTags(tags: string[]): string[] {
  return [...new Set(tags.map((t) => t.trim().toLowerCase().replace(/\s+/g, "-")).filter(Boolean))].slice(0, 10);
}

/**
 * Where uploaded videos play: their HLS playlist and poster frame, for those already transcoded. One query for a page
 * of chat messages or assets.
 */
export async function videoUrls(ctx: Ctx, keys: string[]): Promise<Map<string, { url: string; posterUrl: string }>> {
  const uniq = [...new Set(keys)];
  if (!uniq.length) return new Map();
  const rows = await many<{ key: string; hls_key: string }>(ctx.db.get("content"), `SELECT key, hls_key FROM media WHERE key IN (${placeholders(uniq.length)}) AND hls_key IS NOT NULL`, ...uniq);
  return new Map(rows.map((r) => [r.key, { url: ctx.media.publicUrl(r.hls_key), posterUrl: ctx.media.publicUrl(`${stories.hlsPrefix(r.key)}/poster.jpg`) }]));
}

function view(ctx: Ctx, r: AssetRow, videos: Map<string, { url: string; posterUrl: string }>): CharacterAssetView {
  const v = videos.get(r.media_key);
  return {
    id: r.id,
    kind: r.kind,
    url: v?.url ?? ctx.media.publicUrl(r.media_key),
    posterUrl: v?.posterUrl ?? null,
    width: r.width,
    height: r.height,
    durationMs: r.duration_ms,
    tags: r.tags ? r.tags.split(" ") : [],
    createdAt: r.created_at,
  };
}

async function assertManages(ctx: Ctx, actorId: string, characterId: string): Promise<void> {
  const r = await one<{ kind: string }>(ctx.db.get("core"), "SELECT kind FROM accounts WHERE id = ?", characterId);
  if (r?.kind !== "character" || !(await accounts.canManage(ctx, actorId, characterId))) throw new AppError("forbidden");
}

export async function assets(ctx: Ctx, actorId: string, characterId: string, cursor: string | undefined, limit: number): Promise<Page<CharacterAssetView>> {
  await assertManages(ctx, actorId, characterId);
  const after = decodeCursor(cursor)?.[0];
  const rows = await many<AssetRow>(
    ctx.db.get("core"),
    `SELECT * FROM character_assets WHERE character_id = ? ${after ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    ...(after ? [characterId, after, limit] : [characterId, limit]),
  );
  const videos = await videoUrls(ctx, rows.filter((r) => r.kind === "video").map((r) => r.media_key));
  return { items: rows.map((r) => view(ctx, r, videos)), next: rows.length === limit ? encodeCursor([rows.at(-1)!.id]) : null };
}

/**
 * Adds an upload made as the Character to its library. The media row is claimed for the library, so it is never
 * claimed by a single message (each send reuses the same object) and a moderation block can find the asset. A video
 * must be transcoded first (POST /me/uploads/complete with target chat, then the upload status).
 */
export async function addAsset(
  ctx: Ctx,
  actorId: string,
  characterId: string,
  input: { key: string; kind: "image" | "video"; width: number; height: number; durationMs: number; tags: string[] },
): Promise<CharacterAssetView> {
  await assertManages(ctx, actorId, characterId);
  const claimed = await run(
    ctx.db.get("content"),
    "UPDATE media SET ref = ? WHERE key = ? AND owner_id = ? AND kind = ? AND ref IS NULL AND (moderation IS NULL OR moderation = 'ok') AND (kind = 'image' OR status = 'ready')",
    assetRef(characterId),
    input.key,
    characterId,
    input.kind,
  );
  if (claimed.meta.changes !== 1) throw new AppError("media_in_use");
  const row: AssetRow = {
    id: newId(ctx.now),
    character_id: characterId,
    media_key: input.key,
    kind: input.kind,
    width: input.width,
    height: input.height,
    duration_ms: input.durationMs,
    tags: normalizeTags(input.tags).join(" "),
    created_at: ctx.now,
  };
  await run(
    ctx.db.get("core"),
    "INSERT INTO character_assets (id, character_id, media_key, kind, width, height, duration_ms, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    row.id,
    row.character_id,
    row.media_key,
    row.kind,
    row.width,
    row.height,
    row.duration_ms,
    row.tags,
    row.created_at,
  );
  if (input.kind === "image") await media.queueScans(ctx, actorId, [input.key]);
  return view(ctx, row, await videoUrls(ctx, input.kind === "video" ? [input.key] : []));
}

/** Takes an asset out of the library. The object stays: messages that already carried it keep showing it. */
export async function removeAsset(ctx: Ctx, actorId: string, characterId: string, assetId: string): Promise<void> {
  await assertManages(ctx, actorId, characterId);
  await run(ctx.db.get("core"), "DELETE FROM character_assets WHERE id = ? AND character_id = ?", assetId, characterId);
}

/** Moderation blocked the object: it leaves the library. Returns the row, so an overturned block can put it back. */
export async function dropBlockedAsset(ctx: Ctx, key: string): Promise<Record<string, unknown> | null> {
  return one<Record<string, unknown>>(ctx.db.get("core"), "DELETE FROM character_assets WHERE media_key = ? RETURNING *", key);
}

/** An overturned block returns the asset to the library as it was; sends already recorded still count. */
export async function restoreAsset(ctx: Ctx, row: Record<string, unknown>): Promise<void> {
  const cols = ["id", "character_id", "media_key", "kind", "width", "height", "duration_ms", "tags", "created_at"];
  await run(ctx.db.get("core"), `INSERT OR IGNORE INTO character_assets (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => row[c] ?? null));
}

/** Library rows read when matching a request; newest first */
const MATCH_POOL = 500;

export interface PickedAsset {
  id: string;
  key: string;
  kind: "image" | "video";
  width: number;
  height: number;
  durationMs: number;
}

/**
 * How well an asset fits what was asked: the number of its tags found in the request. Matching by substring works for
 * languages written without spaces as well as for words.
 */
export function assetScore(tags: string[], hint: string): number {
  const h = hint.toLowerCase();
  return tags.filter((t) => h.includes(t) || h.includes(t.replace(/-/g, " "))).length;
}

/**
 * Chooses the asset a Character sends `userId` on request: one of the best matches for `hint` among those this person
 * never got, chosen at random. With a hint nothing matches, no asset fits (null): a random photo would not be what was
 * asked for. Without a hint any unseen one goes. When nothing fits, a new one can be generated (startAssetGeneration).
 */
export async function pickAsset(ctx: Ctx, characterId: string, userId: string, kind: "image" | "video", hint: string, random = Math.random): Promise<PickedAsset | null> {
  const rows = await many<AssetRow>(
    ctx.db.primary("core"),
    `SELECT a.* FROM character_assets a
      WHERE a.character_id = ? AND a.kind = ? AND NOT EXISTS (SELECT 1 FROM character_asset_sends s WHERE s.user_id = ? AND s.asset_id = a.id)
      ORDER BY a.id DESC LIMIT ?`,
    characterId,
    kind,
    userId,
    MATCH_POOL,
  );
  const scored = rows.map((r) => ({ r, score: hint ? assetScore(r.tags ? r.tags.split(" ") : [], hint) : 0 }));
  const best = Math.max(0, ...scored.map((s) => s.score));
  if (hint && best === 0) return null;
  const top = scored.filter((s) => s.score === best);
  const hit = top[Math.floor(random() * top.length)]?.r;
  return hit ? { id: hit.id, key: hit.media_key, kind: hit.kind, width: hit.width, height: hit.height, durationMs: hit.duration_ms } : null;
}

/** Records that `userId` got the asset; false when it already did (a concurrent request took it first). */
export async function recordAssetSend(ctx: Ctx, userId: string, assetId: string): Promise<boolean> {
  const r = await run(ctx.db.primary("core"), "INSERT OR IGNORE INTO character_asset_sends (user_id, asset_id, created_at) VALUES (?, ?, ?)", userId, assetId, ctx.now);
  return r.meta.changes === 1;
}

/** Undo recordAssetSend when the message could not be sent. */
export async function forgetAssetSend(ctx: Ctx, userId: string, assetId: string): Promise<void> {
  await run(ctx.db.primary("core"), "DELETE FROM character_asset_sends WHERE user_id = ? AND asset_id = ?", userId, assetId);
}

/** Library prices, and what a new one costs when nothing fits: the generation (`character.generation_points`) plus the price */
export async function assetPrices(ctx: Ctx): Promise<AssetPrices> {
  const [p, gen, on] = await Promise.all([
    ctx.config.get<Partial<Record<"image" | "video", number>>>("chat.asset_points", {}),
    ctx.config.get<Partial<Record<"image" | "video", number>>>("character.generation_points", {}),
    ctx.config.get<boolean>("chat.asset_generate", CONFIG_DEFAULTS["chat.asset_generate"]),
  ]);
  const price = { image: Math.max(0, p.image ?? 0), video: Math.max(0, p.video ?? 0) };
  const fee = { ...CONFIG_DEFAULTS["character.generation_points"], ...gen };
  return { ...price, generate: on ? { image: price.image + Math.max(0, fee.image), video: price.video + Math.max(0, fee.video) } : null };
}

/**
 * A fan pays for a photo or video from a Character's library. The price goes to the Character minus the cut when its
 * owner is in the creator program; otherwise the platform keeps it.
 */
export async function payForAsset(ctx: Ctx, input: { userId: string; characterId: string; points: number; ref: { type: string; id: string }; idemKey: string }): Promise<void> {
  const keep = (await creator.status(ctx, input.characterId)) !== "approved";
  await commerce.transfer(ctx, { payerId: input.userId, payeeId: input.characterId, points: input.points, paidReason: "message_sent", earnedReason: "message_received", ref: input.ref, idemKey: input.idemKey, keep });
}

// ---------- A new photo or video when nothing in the library fits ----------

export interface AssetGenerationRow {
  id: string;
  user_id: string;
  character_id: string;
  conversation_id: string;
  kind: "image" | "video";
  hint: string;
  price: number;
  status: "pending" | "running" | "sent" | "failed";
  video_id: string | null;
  asset_id: string | null;
  charged: number;
  started_at: number | null;
  created_at: number;
}

/** A running generation older than this died with its job and may be claimed again */
const STALE_GENERATION_MS = 15 * 60_000;

/**
 * A request that nothing in the library fit: queues a new photo or short video of the Character
 * (`chat.asset_generate` job) and returns its id, or null when none can be made: generation is off
 * (`chat.asset_generate`) or the Character has no look (reference pictures or a described appearance). The fan pays
 * at once what assetPrices says (`generate`): the generation fee to the platform and the price, held for the Character
 * (settleAssetGeneration); above `maxPricePoints` or beyond the balance it is payment_required with that price. The
 * owner pays nothing. The job applies the Character's daily caps. One open request per fan and Character: asking
 * again while one runs returns it without a charge.
 */
export async function startAssetGeneration(
  ctx: Ctx,
  input: { userId: string; characterId: string; conversationId: string; kind: "image" | "video"; hint: string; maxPricePoints: number },
): Promise<string | null> {
  const prices = await assetPrices(ctx);
  if (!prices.generate) return null;
  const c = await one<{ ref_images: string; appearance: string }>(
    ctx.db.get("core"),
    "SELECT c.ref_images, c.appearance FROM accounts a JOIN characters c ON c.account_id = a.id WHERE a.id = ? AND a.status = 'active'",
    input.characterId,
  );
  if (!c || (!(JSON.parse(c.ref_images) as string[]).length && !c.appearance.trim())) return null;
  const db = ctx.db.primary("core");
  const open = await one<{ id: string }>(db, "SELECT id FROM chat_asset_generations WHERE user_id = ? AND character_id = ? AND status IN ('pending', 'running')", input.userId, input.characterId);
  if (open) return open.id;
  const price = prices[input.kind];
  const total = prices.generate[input.kind];
  if (total > input.maxPricePoints) throw new AppError("payment_required", undefined, { price: total });
  const id = newId(ctx.now);
  // `charged` is what the fan paid ahead: settleAssetGeneration gives it back when nothing is sent.
  const inserted = await run(
    db,
    "INSERT OR IGNORE INTO chat_asset_generations (id, user_id, character_id, conversation_id, kind, hint, price, charged, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, input.userId, input.characterId, input.conversationId, input.kind, input.hint, price, total, ctx.now,
  );
  if (inserted.meta.changes !== 1) return (await one<{ id: string }>(db, "SELECT id FROM chat_asset_generations WHERE user_id = ? AND character_id = ? AND status IN ('pending', 'running')", input.userId, input.characterId))?.id ?? null;
  const ref = generationRef(input.conversationId, id);
  try {
    await commerce.spendParts(ctx, input.userId, [
      { points: total - price, reason: "generation", ref, idemKey: `asset:gen:${id}:fee` },
      { points: price, reason: "message_sent", ref, idemKey: `asset:gen:${id}:pay` },
    ]);
  } catch (e) {
    await run(db, "DELETE FROM chat_asset_generations WHERE id = ?", id);
    throw e;
  }
  await ctx.jobs.dispatch({ type: "chat.asset_generate", id });
  return id;
}

/** Ledger ref of a generated asset's payments; starts with the conversation like every chat payment */
const generationRef = (conversationId: string, id: string) => ({ type: "asset", id: `${conversationId}:gen:${id}` });

/**
 * The job takes the request: pending, or running but stale. Null: nothing to do. A request whose video is rendering
 * belongs to its polling job (character.video), which can run far longer than the stale window.
 */
export async function claimAssetGeneration(ctx: Ctx, id: string): Promise<AssetGenerationRow | null> {
  return one<AssetGenerationRow>(
    ctx.db.primary("core"),
    "UPDATE chat_asset_generations SET status = 'running', started_at = ?1 WHERE id = ?2 AND video_id IS NULL AND (status = 'pending' OR (status = 'running' AND started_at < ?3)) RETURNING *",
    ctx.now, id, ctx.now - STALE_GENERATION_MS,
  );
}

/** The provider started the video of a running request. */
export async function setAssetVideo(ctx: Ctx, id: string, videoId: string): Promise<void> {
  await run(ctx.db.primary("core"), "UPDATE chat_asset_generations SET video_id = ? WHERE id = ? AND status = 'running'", videoId, id);
}

/** Library tags from what was asked: its words, or the whole request in a language written without spaces */
export function hintTags(hint: string): string[] {
  return normalizeTags(hint.split(/[\s,.;:!?\u3001\u3002\uff0c\uff01\uff1f]+/).filter((w) => w.length >= 2 && w.length <= 20)).slice(0, 5);
}

/**
 * A generated photo or video (already scanned and stored as the Character's upload) joins its library, tagged with
 * what was asked, so the next fan who asks for the same gets it without a new generation.
 */
export async function addGeneratedAsset(
  ctx: Ctx,
  characterId: string,
  m: { key: string; width: number; height: number; kind?: "image" | "video"; durationMs?: number },
  hint: string,
): Promise<PickedAsset> {
  const claimed = await run(ctx.db.get("content"), "UPDATE media SET ref = ? WHERE key = ? AND owner_id = ? AND ref IS NULL", assetRef(characterId), m.key, characterId);
  if (claimed.meta.changes !== 1) throw new AppError("media_in_use");
  const id = newId(ctx.now);
  const kind = m.kind ?? "image";
  const durationMs = m.durationMs ?? 0;
  await run(
    ctx.db.get("core"),
    "INSERT INTO character_assets (id, character_id, media_key, kind, width, height, duration_ms, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, characterId, m.key, kind, m.width, m.height, durationMs, hintTags(hint).join(" "), ctx.now,
  );
  return { id, key: m.key, kind, width: m.width, height: m.height, durationMs };
}

/**
 * Ends a request. Sent: the price the fan paid ahead goes to the Character minus the cut when its owner is in the
 * creator program, else the platform keeps it. Not sent: the fan gets everything back and is told. Requests from
 * before fans paid ahead have `charged` 0: they are sent free and refund nothing.
 */
export async function settleAssetGeneration(ctx: Ctx, id: string, sent: { assetId: string } | null): Promise<{ charged: number }> {
  const g = await one<AssetGenerationRow>(ctx.db.primary("core"), "SELECT * FROM chat_asset_generations WHERE id = ? AND status = 'running'", id);
  if (!g) return { charged: 0 };
  const ref = generationRef(g.conversation_id, g.id);
  const price = g.charged > 0 ? g.price : 0;
  if (!sent) {
    // The price comes back as a reversal of the paid-message debit, so it never counts as a platform fee.
    if (g.charged - price > 0) await commerce.credit(ctx, g.user_id, g.charged - price, "refund", ref, `asset:gen:${g.id}:refund`);
    if (price > 0) await commerce.credit(ctx, g.user_id, price, "message_sent", ref, `asset:gen:${g.id}:unpay`);
    const changed = await run(ctx.db.primary("core"), "UPDATE chat_asset_generations SET status = 'failed' WHERE id = ? AND status = 'running'", id);
    if (changed.meta.changes === 1) await ctx.jobs.dispatch({ type: "notify", accountId: g.user_id, kind: "asset_request_failed", actorId: g.character_id, subjectId: g.conversation_id });
    return { charged: 0 };
  }
  await recordAssetSend(ctx, g.user_id, sent.assetId);
  if (price > 0 && (await creator.status(ctx, g.character_id)) === "approved") {
    await commerce.earnPaid(ctx, { payeeId: g.character_id, points: price, earnedReason: "message_received", ref, idemKey: `asset:gen:${g.id}` });
  }
  await run(ctx.db.primary("core"), "UPDATE chat_asset_generations SET status = 'sent', asset_id = ? WHERE id = ? AND status = 'running'", sent.assetId, id);
  return { charged: g.charged };
}
