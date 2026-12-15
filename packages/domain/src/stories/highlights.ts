/**
 * Highlights: named collections of an account's Stories on its profile. A Story in at least one Highlight is
 * "pinned" (stories.pinned counts its Highlights) and the expiry sweep skips it and its media; once no Highlight
 * holds it, the next sweep collects it if it has expired. Visibility follows the reel.
 */
import type { HighlightReelView, HighlightView } from "@app/contracts";
import { AppError, newId } from "@app/core";
import { batch, many, one, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import { access, mediaView, STORY_SELECT, storyViews, tippable, type StoredMedia, type StoryRow } from "./shared.ts";

const MAX_HIGHLIGHTS = 100;
const MAX_ITEMS = 100;

/** Recount pinned from highlight_items, so concurrent edits cannot leave the counter wrong */
const repin = (ctx: Ctx, storyIds: string[]) =>
  stmt(ctx.db.get("content"), `UPDATE stories SET pinned = (SELECT COUNT(*) FROM highlight_items i WHERE i.story_id = stories.id) WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(storyIds));

/** Adds those of the ids that are the author's Stories, still exist and are not taken down */
function addStmts(ctx: Ctx, highlightId: string, authorId: string, storyIds: string[]) {
  const db = ctx.db.get("content");
  return [
    stmt(
      db,
      `INSERT OR IGNORE INTO highlight_items (highlight_id, story_id, added_at)
       SELECT ?, id, ? FROM stories WHERE id IN (SELECT value FROM json_each(?)) AND author_id = ? AND removed_at IS NULL`,
      highlightId,
      ctx.now,
      JSON.stringify(storyIds),
      authorId,
    ),
    repin(ctx, storyIds),
  ];
}

async function ownedStories(ctx: Ctx, authorId: string, storyIds: string[]): Promise<void> {
  const uniq = [...new Set(storyIds)];
  const rows = await many<{ id: string }>(ctx.db.get("content"), `SELECT id FROM stories WHERE id IN (SELECT value FROM json_each(?)) AND author_id = ? AND removed_at IS NULL`, JSON.stringify(uniq), authorId);
  if (rows.length !== uniq.length) throw new AppError("not_found");
}

async function managed(ctx: Ctx, actorId: string, highlightId: string): Promise<{ account_id: string }> {
  const h = await one<{ account_id: string }>(ctx.db.get("content"), "SELECT account_id FROM highlights WHERE id = ?", highlightId);
  if (!h) throw new AppError("not_found");
  if (!(await accounts.canManage(ctx, actorId, h.account_id))) throw new AppError("forbidden");
  return h;
}

/** New Highlights go first on the profile. */
export async function createHighlight(ctx: Ctx, actorId: string, input: { authorId: string; title: string; storyIds: string[]; coverStoryId?: string }): Promise<string> {
  if (!(await accounts.canManage(ctx, actorId, input.authorId))) throw new AppError("forbidden");
  const db = ctx.db.get("content");
  const existing = await one<{ n: number; first: number | null }>(db, "SELECT COUNT(*) AS n, MIN(position) AS first FROM highlights WHERE account_id = ?", input.authorId);
  if ((existing?.n ?? 0) >= MAX_HIGHLIGHTS) throw new AppError("bad_request", "too many highlights");
  await ownedStories(ctx, input.authorId, input.storyIds);
  const id = newId(ctx.now);
  const cover = input.coverStoryId && input.storyIds.includes(input.coverStoryId) ? input.coverStoryId : null;
  await batch(db, [
    stmt(db, "INSERT INTO highlights (id, account_id, title, cover_story_id, position, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, input.authorId, input.title, cover, (existing?.first ?? 1) - 1, ctx.now),
    ...addStmts(ctx, id, input.authorId, input.storyIds),
  ]);
  return id;
}

/** Rename, change the cover, add or remove Stories. A Highlight left empty is deleted. */
export async function updateHighlight(ctx: Ctx, actorId: string, highlightId: string, patch: { title?: string; coverStoryId?: string; add: string[]; remove: string[] }): Promise<void> {
  const h = await managed(ctx, actorId, highlightId);
  const db = ctx.db.get("content");
  if (patch.add.length) {
    await ownedStories(ctx, h.account_id, patch.add);
    const n = await one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM highlight_items WHERE highlight_id = ?", highlightId);
    if ((n?.n ?? 0) + patch.add.length > MAX_ITEMS) throw new AppError("bad_request", "too many stories");
  }
  if (patch.coverStoryId !== undefined) {
    const inside = patch.add.includes(patch.coverStoryId) || (await one(db, "SELECT 1 FROM highlight_items WHERE highlight_id = ? AND story_id = ?", highlightId, patch.coverStoryId));
    if (!inside) throw new AppError("bad_request");
  }
  const rm = patch.remove;
  await batch(db, [
    ...(patch.title !== undefined ? [stmt(db, "UPDATE highlights SET title = ? WHERE id = ?", patch.title, highlightId)] : []),
    ...(patch.add.length ? addStmts(ctx, highlightId, h.account_id, patch.add) : []),
    ...(rm.length
      ? [
          stmt(db, `DELETE FROM highlight_items WHERE highlight_id = ? AND story_id IN (SELECT value FROM json_each(?))`, highlightId, JSON.stringify(rm)),
          stmt(db, `UPDATE highlights SET cover_story_id = NULL WHERE id = ? AND cover_story_id IN (SELECT value FROM json_each(?))`, highlightId, JSON.stringify(rm)),
          repin(ctx, rm),
        ]
      : []),
    ...(patch.coverStoryId !== undefined ? [stmt(db, "UPDATE highlights SET cover_story_id = ? WHERE id = ?", patch.coverStoryId, highlightId)] : []),
    stmt(db, "DELETE FROM highlights WHERE id = ? AND NOT EXISTS (SELECT 1 FROM highlight_items WHERE highlight_id = ?)", highlightId, highlightId),
  ]);
}

/** Deleting a Highlight unpins its Stories; expired ones are then collected by the next sweep. */
export async function deleteHighlight(ctx: Ctx, actorId: string, highlightId: string): Promise<void> {
  await managed(ctx, actorId, highlightId);
  const db = ctx.db.get("content");
  const items = await many<{ story_id: string }>(db, "SELECT story_id FROM highlight_items WHERE highlight_id = ?", highlightId);
  const ids = items.map((i) => i.story_id);
  await batch(db, [
    stmt(db, "DELETE FROM highlights WHERE id = ?", highlightId),
    stmt(db, "DELETE FROM highlight_items WHERE highlight_id = ?", highlightId),
    ...(ids.length ? [repin(ctx, ids)] : []),
  ]);
}

/** ids must list every Highlight of the account, in the new order. */
export async function reorderHighlights(ctx: Ctx, actorId: string, accountId: string, ids: string[]): Promise<void> {
  if (!(await accounts.canManage(ctx, actorId, accountId))) throw new AppError("forbidden");
  const db = ctx.db.get("content");
  const rows = await many<{ id: string }>(db, "SELECT id FROM highlights WHERE account_id = ?", accountId);
  const have = new Set(rows.map((r) => r.id));
  if (new Set(ids).size !== ids.length || ids.length !== have.size || !ids.every((id) => have.has(id))) throw new AppError("bad_request");
  if (!ids.length) return;
  await batch(db, ids.map((id, i) => stmt(db, "UPDATE highlights SET position = ? WHERE id = ? AND account_id = ?", i, id, accountId)));
}

interface HighlightRow { id: string; account_id: string; title: string; cover_story_id: string | null; n: number; first_id: string }

/** Counts and covers skip Stories taken down by moderation; a Highlight with none left is not shown. */
async function toViews(ctx: Ctx, rows: HighlightRow[]): Promise<HighlightView[]> {
  const coverIds = [...new Set(rows.flatMap((r) => [r.first_id, ...(r.cover_story_id ? [r.cover_story_id] : [])]))];
  const media = coverIds.length
    ? await many<{ id: string; media: string }>(ctx.db.get("content"), `SELECT id, media FROM stories WHERE id IN (SELECT value FROM json_each(?)) AND removed_at IS NULL`, JSON.stringify(coverIds))
    : [];
  const byId = new Map(media.map((m) => [m.id, JSON.parse(m.media) as StoredMedia]));
  return rows.map((r) => {
    const m = (r.cover_story_id && byId.get(r.cover_story_id)) || byId.get(r.first_id);
    return { id: r.id, title: r.title, cover: m ? mediaView(ctx, m) : null, count: r.n };
  });
}

const HIGHLIGHT_SELECT = `SELECT h.id, h.account_id, h.title, h.cover_story_id, COUNT(*) AS n, MIN(s.id) AS first_id
  FROM highlights h
  JOIN highlight_items i ON i.highlight_id = h.id
  JOIN stories s ON s.id = i.story_id AND s.removed_at IS NULL`;

/** An account's Highlights in profile order */
export async function highlights(ctx: Ctx, username: string): Promise<HighlightView[]> {
  const a = await accounts.byUsername(ctx, username);
  if (!a || !(await access(ctx, a.id))) throw new AppError("not_found");
  const rows = await many<HighlightRow>(ctx.db.get("content"), `${HIGHLIGHT_SELECT} WHERE h.account_id = ? GROUP BY h.id ORDER BY h.position, h.id LIMIT ?`, a.id, MAX_HIGHLIGHTS);
  return toViews(ctx, rows);
}

/** One Highlight's Stories, oldest first. They are shown as seen: Highlights always play from the start. */
export async function highlightReel(ctx: Ctx, highlightId: string): Promise<HighlightReelView> {
  const db = ctx.db.get("content");
  const h = await one<HighlightRow>(db, `${HIGHLIGHT_SELECT} WHERE h.id = ? GROUP BY h.id`, highlightId);
  if (!h) throw new AppError("not_found");
  const allowed = await access(ctx, h.account_id);
  if (!allowed) throw new AppError("not_found");
  const viewer = ctx.viewer?.id ?? "";
  const [summaries, rows, [view]] = await Promise.all([
    accounts.summaries(ctx, [h.account_id]),
    many<StoryRow>(
      db,
      `${STORY_SELECT} JOIN highlight_items hi ON hi.story_id = s.id WHERE hi.highlight_id = ? AND s.removed_at IS NULL ORDER BY s.id LIMIT ?`,
      viewer,
      viewer,
      viewer,
      highlightId,
      MAX_ITEMS,
    ),
    toViews(ctx, [h]),
  ]);
  const account = summaries.get(h.account_id);
  if (!account) throw new AppError("not_found");
  const items = (await storyViews(ctx, rows, allowed.canManage)).map((s) => ({ ...s, seen: true }));
  return { account, items, canManage: allowed.canManage, tippable: await tippable(ctx, h.account_id, allowed.canManage), highlight: view! };
}
