/** Announcement banners, admin overrides of the bundled UI copy, and the staff inbox. */
import type { AnnouncementView, CopyOverrideView, LiveAnnouncement } from "@app/contracts";
import { AppError, newId } from "@app/core";
import { many, run } from "@app/db";
import type { Ctx } from "../context.ts";

export * from "./inbox.ts";

type Row = { id: string; title: string; body: string; link_url: string | null; audience: AnnouncementView["audience"]; locale: string | null; starts_at: number; ends_at: number | null; created_at: number; cancelled_at: number | null };

const toView = (r: Row): AnnouncementView => ({ id: r.id, title: r.title, body: r.body, linkUrl: r.link_url, audience: r.audience, locale: r.locale, startsAt: r.starts_at, endsAt: r.ends_at, createdAt: r.created_at, cancelledAt: r.cancelled_at });

export interface AnnouncementInput { title: string; body: string; linkUrl: string | null; audience: AnnouncementView["audience"]; locale: string | null; startsAt: number; endsAt: number | null }

export async function announcements(ctx: Ctx): Promise<AnnouncementView[]> {
  return (await many<Row>(ctx.db.primary("core"), "SELECT * FROM announcements ORDER BY starts_at DESC, id DESC LIMIT 100")).map(toView);
}

export async function saveAnnouncement(ctx: Ctx, actorId: string, id: string | null, a: AnnouncementInput): Promise<string> {
  if (a.endsAt !== null && a.endsAt <= a.startsAt) throw new AppError("bad_request");
  const db = ctx.db.primary("core");
  if (id) {
    const r = await run(
      db,
      "UPDATE announcements SET title = ?, body = ?, link_url = ?, audience = ?, locale = ?, starts_at = ?, ends_at = ? WHERE id = ? AND cancelled_at IS NULL",
      a.title, a.body, a.linkUrl, a.audience, a.locale, a.startsAt, a.endsAt, id,
    );
    if (!r.meta.changes) throw new AppError("not_found");
    return id;
  }
  const nid = newId(ctx.now);
  await run(
    db,
    "INSERT INTO announcements (id, title, body, link_url, audience, locale, starts_at, ends_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    nid, a.title, a.body, a.linkUrl, a.audience, a.locale, a.startsAt, a.endsAt, actorId, ctx.now,
  );
  return nid;
}

export async function cancelAnnouncement(ctx: Ctx, id: string): Promise<void> {
  await run(ctx.db.primary("core"), "UPDATE announcements SET cancelled_at = ? WHERE id = ? AND cancelled_at IS NULL", ctx.now, id);
}

/**
 * Banners running now for this viewer: audience by membership tier (0 = free), locale exact or unset. The live set is
 * small; the index keeps the read to announcements that have started.
 */
export async function live(ctx: Ctx, tier: number | null, locale: string): Promise<LiveAnnouncement[]> {
  const rows = await many<Row>(
    ctx.db.get("core"),
    "SELECT * FROM announcements INDEXED BY announcements_live WHERE cancelled_at IS NULL AND starts_at <= ?1 AND (ends_at IS NULL OR ends_at > ?1) AND (locale IS NULL OR locale = ?2) ORDER BY starts_at DESC LIMIT 20",
    ctx.now,
    locale,
  );
  return rows
    .filter((r) => r.audience === "all" || (tier !== null && (r.audience === "members" ? tier > 0 : tier === 0)))
    .slice(0, 3)
    .map((r) => ({ id: r.id, title: r.title, body: r.body, linkUrl: r.link_url }));
}

export async function copyOverrides(ctx: Ctx, locale?: string): Promise<CopyOverrideView[]> {
  const rows = await many<{ locale: string; key: string; value: string; updated_at: number }>(
    locale ? ctx.db.get("core") : ctx.db.primary("core"),
    locale ? "SELECT locale, key, value, updated_at FROM copy_overrides WHERE locale = ?" : "SELECT locale, key, value, updated_at FROM copy_overrides ORDER BY locale, key",
    ...(locale ? [locale] : []),
  );
  return rows.map((r) => ({ locale: r.locale, key: r.key, value: r.value, updatedAt: r.updated_at }));
}

/** The caller checks the key against the bundled catalogs; a null value removes the override. */
export async function setCopy(ctx: Ctx, actorId: string, locale: string, key: string, value: string | null): Promise<void> {
  const db = ctx.db.primary("core");
  if (value === null) await run(db, "DELETE FROM copy_overrides WHERE locale = ? AND key = ?", locale, key);
  else await run(db, "INSERT INTO copy_overrides (locale, key, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(locale, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at", locale, key, value, actorId, ctx.now);
}
