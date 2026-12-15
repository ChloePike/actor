/** Hand-picked slots on the home, explore and drama surfaces, and entries staff took off the explore charts. */
import { FEATURED_SUBJECT, type Chart, type ChartEntryView, type ChartHiddenView, type FeaturedItem, type FeaturedPlacement, type FeaturedSlotView, type FeaturedSubject, type Page, type RankedChart } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { many, one, placeholders, run } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import * as drama from "../drama/index.ts";
import * as posts from "../posts/index.ts";

const LIVE = 20;

type SlotRow = { id: string; placement: FeaturedPlacement; subject: FeaturedSubject; subject_id: string; weight: number; starts_at: number; ends_at: number | null; created_at: number };

/** Ids of the slots running now, highest weight first */
export async function liveIds(ctx: Ctx, placement: FeaturedPlacement): Promise<Array<{ subject: FeaturedSubject; id: string }>> {
  const rows = await many<{ subject: FeaturedSubject; subject_id: string }>(
    ctx.db.get("core"),
    "SELECT subject, subject_id FROM featured_slots WHERE placement = ? AND starts_at <= ?2 AND (ends_at IS NULL OR ends_at > ?2) ORDER BY weight DESC, id LIMIT ?3",
    placement,
    ctx.now,
    LIVE,
  );
  return rows.map((r) => ({ subject: r.subject, id: r.subject_id }));
}

/** Live slots hydrated for the viewer; items they may not see (private, blocked, removed) drop out. */
export async function live(ctx: Ctx, placement: FeaturedPlacement): Promise<FeaturedItem[]> {
  const ids = await liveIds(ctx, placement);
  const of = (k: FeaturedSubject) => ids.filter((i) => i.subject === k).map((i) => i.id);
  const [p, a, s] = await Promise.all([posts.hydrate(ctx, of("post")), accounts.cardsByIds(ctx, of("account")), drama.cardsByIds(ctx, of("series"))]);
  const byId = new Map<string, FeaturedItem>([
    ...p.map((x) => [x.id, { kind: "post", post: x }] as const),
    ...a.map((x) => [x.id, { kind: "account", account: x }] as const),
    ...s.map((x) => [x.id, { kind: "series", series: x }] as const),
  ]);
  return ids.flatMap((i) => byId.get(i.id) ?? []);
}

async function labels(ctx: Ctx, rows: Array<{ subject: FeaturedSubject | "account"; subject_id: string }>): Promise<Map<string, string>> {
  const of = (k: string) => [...new Set(rows.filter((r) => r.subject === k).map((r) => r.subject_id))].slice(0, 100);
  const [p, a, s] = await Promise.all([
    of("post").length ? many<{ id: string; text: string }>(ctx.db.get("content"), `SELECT id, text FROM posts WHERE id IN (${placeholders(of("post").length)})`, ...of("post")) : [],
    accounts.usernames(ctx, of("account")),
    of("series").length ? many<{ id: string; title: string }>(ctx.db.get("content"), `SELECT id, title FROM series WHERE id IN (${placeholders(of("series").length)})`, ...of("series")) : [],
  ]);
  const out = new Map<string, string>();
  for (const x of p) out.set(x.id, x.text.slice(0, 80));
  for (const [id, u] of a) if (u) out.set(id, `@${u}`);
  for (const x of s) out.set(x.id, x.title);
  return out;
}

/** Every slot of a placement (running, scheduled and ended), for the console */
export async function slots(ctx: Ctx, placement: FeaturedPlacement): Promise<FeaturedSlotView[]> {
  const rows = await many<SlotRow>(ctx.db.primary("core"), "SELECT * FROM featured_slots WHERE placement = ? ORDER BY weight DESC, id LIMIT 200", placement);
  const names = await labels(ctx, rows);
  return rows.map((r) => ({ id: r.id, placement: r.placement, subject: r.subject, subjectId: r.subject_id, label: names.get(r.subject_id) ?? null, weight: r.weight, startsAt: r.starts_at, endsAt: r.ends_at, createdAt: r.created_at }));
}

/** `ref` is an id, or "@username" for an account. The item must exist; visibility is checked when it is served. */
export async function addSlot(ctx: Ctx, actorId: string, input: { placement: FeaturedPlacement; subject: FeaturedSubject; ref: string; weight: number; startsAt: number; endsAt: number | null }): Promise<string> {
  if (!FEATURED_SUBJECT[input.placement].includes(input.subject)) throw new AppError("bad_request");
  if (input.endsAt !== null && input.endsAt <= input.startsAt) throw new AppError("bad_request");
  let subjectId = input.ref;
  if (input.subject === "account") {
    const a = await accounts.resolveRef(ctx, input.ref);
    if (!a) throw new AppError("not_found");
    subjectId = a.id;
  } else {
    const table = input.subject === "post" ? "posts" : "series";
    if (!(await one(ctx.db.get("content"), `SELECT 1 FROM ${table} WHERE id = ?`, subjectId))) throw new AppError("not_found");
  }
  const id = newId(ctx.now);
  await run(
    ctx.db.primary("core"),
    "INSERT INTO featured_slots (id, placement, subject, subject_id, weight, starts_at, ends_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, input.placement, input.subject, subjectId, input.weight, input.startsAt, input.endsAt, actorId, ctx.now,
  );
  return id;
}

export async function removeSlot(ctx: Ctx, id: string): Promise<void> {
  await run(ctx.db.primary("core"), "DELETE FROM featured_slots WHERE id = ?", id);
}

const pinOf = (pins: string[], id: string) => (pins.includes(id) ? pins.indexOf(id) + 1 : null);

/** Ids staff took off a chart; the chart reads drop them (pages can come back short, like after the viewer filter). */
export async function hiddenIds(ctx: Ctx, chart: Chart): Promise<Set<string>> {
  return new Set((await many<{ subject_id: string }>(ctx.db.get("core"), "SELECT subject_id FROM chart_hidden WHERE chart = ? LIMIT 1000", chart)).map((r) => r.subject_id));
}

/** Pinned entries of a chart, in position order */
export async function pinnedIds(ctx: Ctx, chart: Chart): Promise<string[]> {
  return (await many<{ subject_id: string }>(ctx.db.get("core"), "SELECT subject_id FROM chart_pins WHERE chart = ? ORDER BY position, created_at LIMIT 20", chart)).map((r) => r.subject_id);
}

/** Pin to the top of a chart (after the earlier pins) or unpin */
export async function setPinned(ctx: Ctx, actorId: string, chart: Chart, subjectId: string, pinned: boolean): Promise<void> {
  const db = ctx.db.primary("core");
  if (pinned) {
    await run(
      db,
      "INSERT OR IGNORE INTO chart_pins (chart, subject_id, position, created_by, created_at) SELECT ?1, ?2, COALESCE(MAX(position), 0) + 1, ?3, ?4 FROM chart_pins WHERE chart = ?1",
      chart,
      subjectId,
      actorId,
      ctx.now,
    );
  } else await run(db, "DELETE FROM chart_pins WHERE chart = ? AND subject_id = ?", chart, subjectId);
}

/**
 * A public chart page with staff curation applied: hidden and pinned entries leave the ranked page, and the first page
 * starts with the pinned ones (`pinnedItems` hydrates them for the viewer, dropping what they may not see).
 */
export async function curate<T extends { id: string }>(ctx: Ctx, chart: Chart, page: Page<T>, first: boolean, pinnedItems: (ids: string[]) => Promise<T[]>): Promise<Page<T>> {
  const [hide, pins] = await Promise.all([hiddenIds(ctx, chart), pinnedIds(ctx, chart)]);
  const pinned = new Set(pins);
  const items = page.items.filter((i) => !hide.has(i.id) && !pinned.has(i.id));
  if (!first || !pins.length) return { ...page, items };
  const top = (await pinnedItems(pins.filter((id) => !hide.has(id)))).filter((i) => pinned.has(i.id));
  return { ...page, items: [...top, ...items] };
}

export async function setHidden(ctx: Ctx, actorId: string, chart: Chart, subjectId: string, hidden: boolean): Promise<void> {
  const db = ctx.db.primary("core");
  if (hidden) await run(db, "INSERT OR IGNORE INTO chart_hidden (chart, subject_id, created_by, created_at) VALUES (?, ?, ?, ?)", chart, subjectId, actorId, ctx.now);
  else await run(db, "DELETE FROM chart_hidden WHERE chart = ? AND subject_id = ?", chart, subjectId);
}

export async function hidden(ctx: Ctx, chart: Chart): Promise<ChartHiddenView[]> {
  const rows = await many<{ subject_id: string; created_at: number }>(ctx.db.primary("core"), "SELECT subject_id, created_at FROM chart_hidden WHERE chart = ? ORDER BY created_at DESC LIMIT 200", chart);
  const names = await labels(ctx, rows.map((r) => ({ subject: chart === "drama" ? "series" : "account", subject_id: r.subject_id })));
  return rows.map((r) => ({ chart, subjectId: r.subject_id, label: names.get(r.subject_id) ?? null, createdAt: r.created_at }));
}

/**
 * A chart as explore ranks it, with its score, for the console. Characters and rising come from the same reads explore
 * uses; series and posts by their trending score (the 10-minute cron). Entries staff hid are kept and marked.
 */
export async function ranking(ctx: Ctx, chart: RankedChart, cursor: string | undefined, limit: number): Promise<Page<ChartEntryView>> {
  if (chart === "characters" || chart === "rising") {
    const page = chart === "characters" ? await accounts.popularCharacters(ctx, cursor, limit) : await accounts.risingAccounts(ctx, "character", cursor, limit);
    const [hide, pins] = await Promise.all([hiddenIds(ctx, chart), pinnedIds(ctx, chart)]);
    return {
      items: page.items.map((a) => ({ id: a.id, label: a.displayName, username: a.username, avatar: a.avatar, score: "growth" in a ? (a.growth as number) : a.followers, hidden: hide.has(a.id), pinned: pinOf(pins, a.id) })),
      next: page.next,
    };
  }
  const c = decodeCursor(cursor);
  const content = ctx.db.get("content");
  const after = c ? "AND (score, id) < (?, ?)" : "";
  const args = c ? [Number(c[0]), c[1], limit + 1] : [limit + 1];
  if (chart === "drama") {
    const [rows, hide, pins] = await Promise.all([
      many<{ id: string; title: string; cover_key: string | null; score: number }>(
        content,
        `SELECT id, title, cover_key, score FROM series INDEXED BY series_rank WHERE status IN ('ongoing', 'completed') ${after} ORDER BY score DESC, id DESC LIMIT ?`,
        ...args,
      ),
      hiddenIds(ctx, "drama"),
      pinnedIds(ctx, "drama"),
    ]);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({ id: r.id, label: r.title, username: null, avatar: r.cover_key ? ctx.media.publicUrl(r.cover_key) : null, score: r.score, hidden: hide.has(r.id), pinned: pinOf(pins, r.id) })),
      next: rows.length > limit && last ? encodeCursor([last.score, last.id]) : null,
    };
  }
  const rows = await many<{ id: string; author_id: string; text: string; score: number }>(
    content,
    `SELECT id, author_id, text, score FROM posts INDEXED BY posts_trending WHERE status = 'published' AND kind IN ('post', 'quote') ${after} ORDER BY score DESC, id DESC LIMIT ?`,
    ...args,
  );
  const page = rows.slice(0, limit);
  const who = await accounts.summaries(ctx, page.map((r) => r.author_id));
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({ id: r.id, label: r.text, username: who.get(r.author_id)?.username ?? null, avatar: who.get(r.author_id)?.avatar ?? null, score: r.score, hidden: false, pinned: null })),
    next: rows.length > limit && last ? encodeCursor([last.score, last.id]) : null,
  };
}
