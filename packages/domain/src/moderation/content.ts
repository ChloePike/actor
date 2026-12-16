/** Admin content search and NSFW mark correction across posts, Shorts, Stories and series. */
import type { AdminContentKind, AdminContentRow, Page } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor } from "@app/core";
import { ftsQuery, many, one, run } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import { noticeRecipient } from "./penalties.ts";

interface Media { key: string; kind: "image" | "video"; poster?: string | null; cover?: string }
type Row = { id: string; author_id: string; text: string; media: string | null; nsfw: number; removed: number; views: number; created_at: number };

const SOURCES: Record<AdminContentKind, { table: string; cols: string; live: string; removed: string }> = {
  post: { table: "posts", cols: "id, author_id, text, media, nsfw, status = 'removed' AS removed, views, created_at", live: "status IN ('published', 'removed') AND kind <> 'repost' AND short = 0", removed: "status = 'removed'" },
  short: { table: "posts", cols: "id, author_id, text, media, nsfw, status = 'removed' AS removed, views, created_at", live: "status IN ('published', 'removed') AND short = 1", removed: "status = 'removed'" },
  story: { table: "stories", cols: "id, author_id, '' AS text, media, nsfw, removed_at IS NOT NULL AS removed, views, created_at", live: "1 = 1", removed: "removed_at IS NOT NULL" },
  series: { table: "series", cols: "id, owner_id AS author_id, title AS text, NULL AS media, nsfw, status = 'removed' AS removed, views, created_at", live: "status <> 'draft'", removed: "status = 'removed'" },
};

/**
 * Newest first, cursor = id. q: "@username" (that author's items), an exact id, or text (posts: full-text, published
 * only, one page; series: title search; Stories have no text).
 */
export async function searchContent(ctx: Ctx, f: { kind: AdminContentKind; q: string; filter: "all" | "nsfw" | "removed"; cursor?: string }, limit: number): Promise<Page<AdminContentRow>> {
  const src = SOURCES[f.kind];
  const db = ctx.db.primary("content");
  const where = [src.live];
  const args: unknown[] = [];
  if (f.filter === "nsfw") where.push("nsfw = 1");
  if (f.filter === "removed") where.push(src.removed);
  const q = f.q.trim();
  let paged = true;
  if (q.startsWith("@")) {
    const a = await accounts.resolveRef(ctx, q);
    if (!a) return { items: [], next: null };
    where.push(f.kind === "series" ? "(owner_id = ? OR lead_id = ?)" : "author_id = ?");
    args.push(...(f.kind === "series" ? [a.id, a.id] : [a.id]));
  } else if (/^[0-9a-z]{20}$/.test(q)) {
    where.push("id = ?");
    args.push(q);
  } else if (q && f.kind !== "story") {
    const match = ftsQuery(q);
    if (!match) return { items: [], next: null };
    const fts = f.kind === "series" ? "series_fts" : "posts_fts";
    where.push(`rowid IN (SELECT rowid FROM ${fts} WHERE ${fts} MATCH ? LIMIT 200)`);
    args.push(match);
    paged = false;
  }
  const c = paged ? decodeCursor(f.cursor) : null;
  if (c) (where.push("id < ?"), args.push(c[0]));
  const rows = await many<Row>(db, `SELECT ${src.cols} FROM ${src.table} WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`, ...args, limit + 1);
  const page = rows.slice(0, limit);
  const names = await accounts.usernames(ctx, page.map((r) => r.author_id));
  const preview = (m: Media | undefined) => {
    const still = !m ? null : m.kind === "image" ? m.key : (m.cover ?? m.poster);
    return still ? ctx.media.publicUrl(still) : null;
  };
  const last = page[page.length - 1];
  return {
    items: page.map((r) => {
      const media = r.media ? (JSON.parse(r.media) as Media[] | Media) : null;
      return {
        kind: f.kind,
        id: r.id,
        author: { id: r.author_id, username: names.get(r.author_id) ?? null },
        text: r.text,
        mediaUrl: preview(Array.isArray(media) ? media[0] : (media ?? undefined)),
        nsfw: !!r.nsfw,
        removed: !!r.removed,
        views: r.views,
        createdAt: r.created_at,
      };
    }),
    next: paged && rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}

/** Staff correction of the publisher's NSFW mark */
/** notify: an added mark is told to the author (a Character's owner), as after a report of unmarked NSFW content */
export async function setNsfw(ctx: Ctx, kind: AdminContentKind, id: string, nsfw: boolean, notify = false): Promise<void> {
  const db = ctx.db.primary("content");
  const r = await run(db, `UPDATE ${SOURCES[kind].table} SET nsfw = ? WHERE id = ?`, nsfw ? 1 : 0, id);
  if (!r.meta.changes) throw new AppError("not_found");
  if (!nsfw || !notify) return;
  const row = await one<{ author_id: string }>(db, `SELECT ${kind === "series" ? "owner_id" : "author_id"} AS author_id FROM ${SOURCES[kind].table} WHERE id = ?`, id);
  if (row) await ctx.jobs.dispatch({ type: "notify", accountId: await noticeRecipient(ctx, row.author_id), kind: "nsfw_marked", actorId: "", subjectId: id });
}
