/**
 * The D1 side of chat: who may message whom (privacy, message requests) and a Character's asset library. Messages
 * and membership live in the Conversation Durable Objects; the Worker layer calls these before and around them.
 */
import type { AssetPrices, CharacterAssetView, DmPolicy, MessagingPrivacy, Page } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { many, one, placeholders, run } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import * as stories from "../stories/index.ts";

export async function privacy(ctx: Ctx, accountId: string): Promise<MessagingPrivacy> {
  const r = await one<{ dm_policy: DmPolicy; show_online: number }>(ctx.db.get("core"), "SELECT dm_policy, show_online FROM accounts WHERE id = ?", accountId);
  if (!r) throw new AppError("not_found");
  return { dmPolicy: r.dm_policy, showOnline: !!r.show_online };
}

export async function setPrivacy(ctx: Ctx, actorId: string, accountId: string, patch: Partial<MessagingPrivacy>): Promise<MessagingPrivacy> {
  if (!(await accounts.canConfigure(ctx, actorId, accountId))) throw new AppError("forbidden");
  const cur = await privacy(ctx, accountId);
  const next = { ...cur, ...patch };
  await run(ctx.db.get("core"), "UPDATE accounts SET dm_policy = ?, show_online = ?, updated_at = ? WHERE id = ?", next.dmPolicy, next.showOnline ? 1 : 0, ctx.now, accountId);
  return next;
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
  if (input.kind === "image") await ctx.jobs.dispatch({ type: "moderation.scan", subject: "media", id: input.key });
  return view(ctx, row, await videoUrls(ctx, input.kind === "video" ? [input.key] : []));
}

/** Takes an asset out of the library. The object stays: messages that already carried it keep showing it. */
export async function removeAsset(ctx: Ctx, actorId: string, characterId: string, assetId: string): Promise<void> {
  await assertManages(ctx, actorId, characterId);
  await run(ctx.db.get("core"), "DELETE FROM character_assets WHERE id = ? AND character_id = ?", assetId, characterId);
}

/** Moderation blocked the object: it leaves the library (the caller deletes the object). */
export async function dropBlockedAsset(ctx: Ctx, key: string): Promise<void> {
  await run(ctx.db.get("core"), "DELETE FROM character_assets WHERE media_key = ?", key);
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
 * asked for. Without a hint any unseen one goes. Generating a new asset when nothing fits needs an image or video
 * generation service, which this platform does not have.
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

export async function assetPrices(ctx: Ctx): Promise<AssetPrices> {
  const p = await ctx.config.get<Partial<AssetPrices>>("chat.asset_points", {});
  return { image: Math.max(0, p.image ?? 0), video: Math.max(0, p.video ?? 0) };
}
