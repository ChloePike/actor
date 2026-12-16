/**
 * Story sounds. Users upload their own audio (no licensed library); a sound is reusable by any Story ("use this
 * sound") and counts its uses. Audio gets no AI scan: the moderation model classifies images and text only, so
 * sounds rely on user reports (reason "copyright" among others) and staff takedown, which hides the sound and plays
 * the Stories that use it without it (moderation.setRemoved). Staff add official sounds in the admin console; they
 * show as the platform's, with an artist line. The server never decodes audio: the duration comes from the client,
 * and the Story cap holds because a clip only plays for as long as its Story shows.
 */
import type { OfficialSoundView, Page, SOUND_LISTS, SoundStoryView, SoundView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, ftsQuery, many, one, placeholders, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import * as graph from "../graph/index.ts";
import { hlsPrefix, type StoredMedia } from "./shared.ts";

export const soundRef = (soundId: string) => `sound:${soundId}`;

type SoundList = (typeof SOUND_LISTS)[number];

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
 * A sound the actor may put on a Story: not taken down, official or owned by an account the actor may see, and the
 * clip start inside the track. Returns the statement that counts the use, to run in the Story's insert batch right
 * after the insert (it only applies when the insert did).
 */
export async function useSound(ctx: Ctx, actorId: string, soundId: string, startMs: number): Promise<D1PreparedStatement> {
  const db = ctx.db.get("content");
  const s = await one<{ owner_id: string; official: number; duration_ms: number }>(db, "SELECT owner_id, official, duration_ms FROM sounds WHERE id = ? AND removed_at IS NULL", soundId);
  if (!s || (!s.official && (await graph.visibility(ctx, [s.owner_id], actorId)).hidden.has(s.owner_id))) throw new AppError("not_found");
  if (startMs >= s.duration_ms) throw new AppError("bad_request", "clip starts after the end");
  return stmt(db, "UPDATE sounds SET uses = uses + 1 WHERE id = ? AND changes() = 1", soundId);
}

const SOUND_COLS = "id, owner_id, title, media_key, duration_ms, uses, official, artist, cover_key, created_at";

interface SoundRow {
  id: string;
  owner_id: string;
  title: string;
  media_key: string;
  duration_ms: number;
  uses: number;
  official: number;
  artist: string | null;
  cover_key: string | null;
  created_at: number;
}

/**
 * Live sound rows as the viewer may see them, in order: an official sound is the platform's and shows no owner; a
 * user's is dropped when its owner is hidden from the viewer (blocks, private accounts).
 */
async function visibleViews(ctx: Ctx, rows: SoundRow[]): Promise<SoundView[]> {
  const owners = [...new Set(rows.filter((r) => !r.official).map((r) => r.owner_id))];
  const [vis, people] = owners.length ? await Promise.all([graph.visibility(ctx, owners), accounts.summaries(ctx, owners)]) : [null, null];
  return rows.flatMap((s): SoundView[] => {
    const owner = s.official ? null : people?.get(s.owner_id);
    if (owner === undefined || (owner && vis?.hidden.has(owner.id))) return [];
    return [
      {
        id: s.id,
        title: s.title,
        owner,
        official: !!s.official,
        artist: s.artist,
        cover: s.cover_key ? ctx.media.publicUrl(s.cover_key) : null,
        url: ctx.media.publicUrl(s.media_key),
        durationMs: s.duration_ms,
        uses: s.uses,
        createdAt: new Date(s.created_at).toISOString(),
      },
    ];
  });
}

/** Sounds shared into a chat, as the viewer may see them: without taken-down ones and those of hidden owners. */
export async function soundCards(ctx: Ctx, soundIds: string[]): Promise<Map<string, SoundView>> {
  const ids = [...new Set(soundIds)].slice(0, 100);
  if (!ids.length) return new Map();
  const rows = await many<SoundRow>(ctx.db.get("content"), `SELECT ${SOUND_COLS} FROM sounds WHERE id IN (${placeholders(ids.length)}) AND removed_at IS NULL`, ...ids);
  return new Map((await visibleViews(ctx, rows)).map((v) => [v.id, v]));
}

/** The sound page; not_found when it was taken down or its owner is hidden from the viewer */
export async function sound(ctx: Ctx, soundId: string): Promise<SoundView> {
  const s = await one<SoundRow>(ctx.db.get("content"), `SELECT ${SOUND_COLS} FROM sounds WHERE id = ? AND removed_at IS NULL`, soundId);
  const [view] = s ? await visibleViews(ctx, [s]) : [];
  if (!view) throw new AppError("not_found");
  return view;
}

/**
 * The music picker (chat attach sheet, Story composer), newest first. Search goes through the trigram index when the
 * query has a term of 3+ characters; a shorter query (common for CJK titles) only looks through the official sounds,
 * a small staff-curated set, so it never scans every upload. Pages can come back short when hidden owners' sounds
 * are dropped; the cursor still moves past them.
 */
export async function soundList(
  ctx: Ctx,
  viewerId: string,
  input: { list: SoundList; q?: string; as?: string },
  cursor: string | undefined,
  limit: number,
): Promise<Page<SoundView>> {
  const db = ctx.db.get("content");
  const c = decodeCursor(cursor);
  const page = async (rows: SoundRow[], key: (r: SoundRow) => string | number) => {
    const last = rows[limit - 1];
    return { items: await visibleViews(ctx, rows.slice(0, limit)), next: rows.length > limit && last ? encodeCursor([key(last)]) : null };
  };
  const byId = (r: SoundRow) => r.id;
  if (input.list === "official") {
    const rows = await many<SoundRow>(
      db,
      `SELECT ${SOUND_COLS} FROM sounds INDEXED BY sounds_official WHERE official = 1 AND removed_at IS NULL ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
      ...(c ? [c[0], limit + 1] : [limit + 1]),
    );
    return page(rows, byId);
  }
  if (input.list === "mine") {
    const owner = input.as ?? viewerId;
    if (owner !== viewerId && !(await accounts.canManage(ctx, viewerId, owner))) throw new AppError("forbidden");
    const rows = await many<SoundRow>(
      db,
      `SELECT ${SOUND_COLS} FROM sounds INDEXED BY sounds_owner WHERE owner_id = ? AND official = 0 AND removed_at IS NULL ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
      owner,
      ...(c ? [c[0], limit + 1] : [limit + 1]),
    );
    return page(rows, byId);
  }
  const q = input.q?.trim() ?? "";
  if (!q) return { items: [], next: null };
  const match = ftsQuery(q);
  if (!match) {
    const rows = await many<SoundRow>(
      db,
      `SELECT ${SOUND_COLS} FROM sounds INDEXED BY sounds_official WHERE official = 1 AND removed_at IS NULL AND instr(lower(title), ?) > 0 ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
      q.toLowerCase(),
      ...(c ? [c[0], limit + 1] : [limit + 1]),
    );
    return page(rows, byId);
  }
  const hits = await many<{ rowid: number }>(
    db,
    `SELECT rowid FROM sounds_fts WHERE sounds_fts MATCH ? ${c ? "AND rowid < ?" : ""} ORDER BY rowid DESC LIMIT ?`,
    match,
    ...(c ? [Number(c[0]), limit + 1] : [limit + 1]),
  );
  if (!hits.length) return { items: [], next: null };
  const found = await many<SoundRow & { r: number }>(db, `SELECT rowid AS r, ${SOUND_COLS} FROM sounds WHERE rowid IN (${placeholders(hits.length)}) AND removed_at IS NULL`, ...hits.map((h) => h.rowid));
  const byRowid = new Map(found.map((r) => [r.r, r]));
  const last = hits[limit - 1];
  return {
    items: await visibleViews(ctx, hits.slice(0, limit).flatMap((h) => byRowid.get(h.rowid) ?? [])),
    next: hits.length > limit && last ? encodeCursor([last.rowid]) : null,
  };
}

// ---------- Official sounds (admin console) ----------

/** The staff member's own unused upload of a kind, or not_found */
async function freeUpload(ctx: Ctx, staffId: string, key: string, kind: "audio" | "image"): Promise<{ bytes: number }> {
  const m = await one<{ bytes: number }>(ctx.db.get("content"), "SELECT bytes FROM media WHERE key = ? AND owner_id = ? AND kind = ? AND ref IS NULL", key, staffId, kind);
  if (!m) throw new AppError("not_found");
  return m;
}

const coverRef = (soundId: string) => `sound-cover:${soundId}`;

/** Turns a staff member's audio upload (and optional cover image) into an official sound; the uploads are claimed in the same batch. */
export async function createOfficialSound(ctx: Ctx, staffId: string, input: { key: string; title: string; artist: string; coverKey: string | null; durationMs: number }): Promise<string> {
  const db = ctx.db.get("content");
  const [m, limits] = await Promise.all([freeUpload(ctx, staffId, input.key, "audio"), soundLimits(ctx), input.coverKey ? freeUpload(ctx, staffId, input.coverKey, "image") : null]);
  if (m.bytes > limits.maxBytes || input.durationMs > limits.maxSeconds * 1000) throw new AppError("sound_too_large", undefined, { maxBytes: limits.maxBytes, seconds: limits.maxSeconds });
  const id = newId(ctx.now);
  const [, inserted] = await batch(db, [
    stmt(db, "UPDATE media SET ref = ? WHERE key = ? AND owner_id = ? AND kind = 'audio' AND ref IS NULL", soundRef(id), input.key, staffId),
    stmt(
      db,
      "INSERT INTO sounds (id, owner_id, title, media_key, duration_ms, official, artist, cover_key, created_at) SELECT ?, ?, ?, ?, ?, 1, ?, ?, ? WHERE changes() = 1",
      id,
      staffId,
      input.title,
      input.key,
      input.durationMs,
      input.artist || null,
      input.coverKey,
      ctx.now,
    ),
    ...(input.coverKey ? [stmt(db, "UPDATE media SET ref = ? WHERE key = ? AND ref IS NULL AND EXISTS (SELECT 1 FROM sounds WHERE id = ?)", coverRef(id), input.coverKey, id)] : []),
  ]);
  if (!inserted?.meta.changes) throw new AppError("media_in_use");
  return id;
}

/** Title, artist line and cover of an official sound. A new cover must be the staff member's unused image upload. */
export async function editOfficialSound(ctx: Ctx, staffId: string, soundId: string, input: { title: string; artist: string; coverKey: string | null }): Promise<void> {
  const db = ctx.db.get("content");
  const s = await one<{ cover_key: string | null }>(db, "SELECT cover_key FROM sounds WHERE id = ? AND official = 1", soundId);
  if (!s) throw new AppError("not_found");
  const newCover = input.coverKey && input.coverKey !== s.cover_key ? input.coverKey : null;
  if (newCover) await freeUpload(ctx, staffId, newCover, "image");
  await batch(db, [
    stmt(db, "UPDATE sounds SET title = ?, artist = ?, cover_key = ? WHERE id = ?", input.title, input.artist || null, input.coverKey, soundId),
    ...(newCover ? [stmt(db, "UPDATE media SET ref = ? WHERE key = ? AND ref IS NULL", coverRef(soundId), newCover)] : []),
  ]);
}

export const isOfficialSound = async (ctx: Ctx, soundId: string) => !!(await one(ctx.db.get("content"), "SELECT 1 FROM sounds WHERE id = ? AND official = 1", soundId));

/** Official sounds for the console, newest first, taken-down ones included */
export async function officialSounds(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<OfficialSoundView>> {
  const c = decodeCursor(cursor);
  const rows = await many<SoundRow & { removed_at: number | null }>(
    ctx.db.get("content"),
    `SELECT ${SOUND_COLS}, removed_at FROM sounds INDEXED BY sounds_official WHERE official = 1 ${c ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    ...(c ? [c[0], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((s) => ({
      id: s.id,
      title: s.title,
      artist: s.artist,
      cover: s.cover_key ? ctx.media.publicUrl(s.cover_key) : null,
      coverKey: s.cover_key,
      url: ctx.media.publicUrl(s.media_key),
      durationMs: s.duration_ms,
      uses: s.uses,
      removed: s.removed_at !== null,
      createdAt: s.created_at,
    })),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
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
