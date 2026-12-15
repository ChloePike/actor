/**
 * Story sounds. Users upload their own audio (no licensed library); a sound is reusable by any Story ("use this
 * sound") and counts its uses. Audio gets no AI scan: the moderation model classifies images and text only, so
 * sounds rely on user reports (reason "copyright" among others) and staff takedown, which hides the sound and plays
 * the Stories that use it without it (moderation.setRemoved). The server never decodes audio: the duration comes from
 * the client, and the Story cap holds because a clip only plays for as long as its Story shows.
 */
import type { Page, SoundStoryView, SoundView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, many, one, placeholders, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import * as graph from "../graph/index.ts";
import { hlsPrefix, type StoredMedia } from "./shared.ts";

export const soundRef = (soundId: string) => `sound:${soundId}`;

export async function soundLimits(ctx: Ctx): Promise<{ maxBytes: number; maxSeconds: number }> {
  const [maxBytes, maxSeconds] = await Promise.all([ctx.config.get<number>("sound.max_bytes", 10 * 1024 * 1024), ctx.config.get<number>("sound.max_seconds", 600)]);
  return { maxBytes, maxSeconds };
}

/**
 * Turn the actor's audio upload into a sound owned by authorId (the actor or an account it manages). The upload is
 * claimed for the sound in the same batch, so one upload backs at most one sound.
 */
export async function createSound(ctx: Ctx, actorId: string, input: { authorId: string; key: string; title: string; durationMs: number }): Promise<string> {
  if (!(await accounts.canManage(ctx, actorId, input.authorId))) throw new AppError("forbidden");
  const db = ctx.db.get("content");
  const [m, limits] = await Promise.all([
    one<{ bytes: number }>(db, "SELECT bytes FROM media WHERE key = ? AND owner_id = ? AND kind = 'audio' AND ref IS NULL", input.key, actorId),
    soundLimits(ctx),
  ]);
  if (!m) throw new AppError("not_found");
  if (m.bytes > limits.maxBytes || input.durationMs > limits.maxSeconds * 1000) throw new AppError("sound_too_large", undefined, { maxBytes: limits.maxBytes, seconds: limits.maxSeconds });
  const id = newId(ctx.now);
  const [, inserted] = await batch(db, [
    stmt(db, "UPDATE media SET ref = ? WHERE key = ? AND owner_id = ? AND kind = 'audio' AND ref IS NULL", soundRef(id), input.key, actorId),
    stmt(
      db,
      "INSERT INTO sounds (id, owner_id, title, media_key, duration_ms, created_at) SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1",
      id,
      input.authorId,
      input.title,
      input.key,
      input.durationMs,
      ctx.now,
    ),
  ]);
  if (!inserted?.meta.changes) throw new AppError("media_in_use");
  return id;
}

/**
 * A sound the actor may put on a Story: not taken down, owned by an account the actor may see, and the clip start
 * inside the track. Returns the statement that counts the use, to run in the Story's insert batch right after the
 * insert (it only applies when the insert did).
 */
export async function useSound(ctx: Ctx, actorId: string, soundId: string, startMs: number): Promise<D1PreparedStatement> {
  const db = ctx.db.get("content");
  const s = await one<{ owner_id: string; duration_ms: number }>(db, "SELECT owner_id, duration_ms FROM sounds WHERE id = ? AND removed_at IS NULL", soundId);
  if (!s || (await graph.visibility(ctx, [s.owner_id], actorId)).hidden.has(s.owner_id)) throw new AppError("not_found");
  if (startMs >= s.duration_ms) throw new AppError("bad_request", "clip starts after the end");
  return stmt(db, "UPDATE sounds SET uses = uses + 1 WHERE id = ? AND changes() = 1", soundId);
}

interface SoundRow {
  id: string;
  owner_id: string;
  title: string;
  media_key: string;
  duration_ms: number;
  uses: number;
  created_at: number;
}

/** Sounds shared into a chat, as the viewer may see them: without taken-down ones and those of hidden owners. */
export async function soundCards(ctx: Ctx, soundIds: string[]): Promise<Map<string, SoundView>> {
  const ids = [...new Set(soundIds)].slice(0, 100);
  if (!ids.length) return new Map();
  const rows = await many<SoundRow>(ctx.db.get("content"), `SELECT id, owner_id, title, media_key, duration_ms, uses, created_at FROM sounds WHERE id IN (${placeholders(ids.length)}) AND removed_at IS NULL`, ...ids);
  const owners = [...new Set(rows.map((r) => r.owner_id))];
  const [vis, people] = await Promise.all([graph.visibility(ctx, owners), accounts.summaries(ctx, owners)]);
  const out = new Map<string, SoundView>();
  for (const s of rows) {
    const owner = people.get(s.owner_id);
    if (!owner || vis.hidden.has(s.owner_id)) continue;
    out.set(s.id, { id: s.id, title: s.title, owner, url: ctx.media.publicUrl(s.media_key), durationMs: s.duration_ms, uses: s.uses, createdAt: new Date(s.created_at).toISOString() });
  }
  return out;
}

/** The sound page; not_found when it was taken down or its owner is hidden from the viewer */
export async function sound(ctx: Ctx, soundId: string): Promise<SoundView> {
  const s = await one<SoundRow>(ctx.db.get("content"), "SELECT id, owner_id, title, media_key, duration_ms, uses, created_at FROM sounds WHERE id = ? AND removed_at IS NULL", soundId);
  if (!s || (await graph.visibility(ctx, [s.owner_id])).hidden.has(s.owner_id)) throw new AppError("not_found");
  const owner = (await accounts.summaries(ctx, [s.owner_id])).get(s.owner_id);
  if (!owner) throw new AppError("not_found");
  return { id: s.id, title: s.title, owner, url: ctx.media.publicUrl(s.media_key), durationMs: s.duration_ms, uses: s.uses, createdAt: new Date(s.created_at).toISOString() };
}

/**
 * Live Stories using a sound, newest first, without authors hidden from the viewer (blocks, private accounts they do
 * not follow) or filtered by them (blocked, muted). One index range read and one visibility query per page; a page
 * can come back short when rows are dropped, and the cursor still moves past them.
 */
export async function soundStories(ctx: Ctx, soundId: string, cursor: string | undefined, limit: number): Promise<Page<SoundStoryView>> {
  await sound(ctx, soundId);
  const c = decodeCursor(cursor);
  const rows = await many<{ id: string; author_id: string; media: string; created_at: number }>(
    ctx.db.get("content"),
    `SELECT id, author_id, media, created_at FROM stories INDEXED BY stories_sound
      WHERE sound_id = ? AND expires_at > ? AND removed_at IS NULL ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    soundId,
    ctx.now,
    ...(c ? [c[0], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const authors = [...new Set(page.map((r) => r.author_id))];
  const [vis, people] = await Promise.all([graph.visibility(ctx, authors), accounts.summaries(ctx, authors)]);
  const last = page[page.length - 1];
  return {
    items: page.flatMap((r): SoundStoryView[] => {
      const author = people.get(r.author_id);
      if (!author || vis.hidden.has(r.author_id) || vis.filtered.has(r.author_id)) return [];
      const m = JSON.parse(r.media) as StoredMedia;
      const thumb = m.kind === "image" ? m.key : (m.poster ?? `${hlsPrefix(m.key)}/poster.jpg`);
      return [{ id: r.id, author, thumb: ctx.media.publicUrl(thumb), createdAt: new Date(r.created_at).toISOString() }];
    }),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}
