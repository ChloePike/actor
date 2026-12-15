/** Announcement banners, admin overrides of the bundled UI copy, and the staff inbox. */
import type { AnnouncementView, CopyOverrideView, LiveAnnouncement } from "@app/contracts";
import { AppError, newId, statCounterKey } from "@app/core";
import { batch, many, one, placeholders, run, stmt } from "@app/db";
import type { Ctx } from "../context.ts";

export * from "./inbox.ts";

type Row = {
  id: string;
  title: string;
  body: string;
  link_url: string | null;
  audience: AnnouncementView["audience"];
  locale: string | null;
  starts_at: number;
  ends_at: number | null;
  created_at: number;
  cancelled_at: number | null;
  push: number;
  pushed_at: number | null;
};

export interface AnnouncementInput { title: string; body: string; linkUrl: string | null; audience: AnnouncementView["audience"]; locale: string | null; startsAt: number; endsAt: number | null; push: boolean }

/** Views and dismissals are counted per UTC day through CounterShard into stats_daily, under these metrics */
const viewMetric = (id: string) => `ann_view_${id}`;
const dismissMetric = (id: string) => `ann_dismiss_${id}`;
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function announcements(ctx: Ctx): Promise<AnnouncementView[]> {
  const core = ctx.db.primary("core");
  const rows = await many<Row>(core, "SELECT * FROM announcements ORDER BY starts_at DESC, id DESC LIMIT 100");
  const started = rows.filter((r) => r.starts_at <= ctx.now);
  const metrics = started.flatMap((r) => [viewMetric(r.id), dismissMetric(r.id)]);
  // One range read over the days since the oldest listed one started
  const counts = metrics.length
    ? await many<{ metric: string; n: number }>(
        core,
        `SELECT metric, SUM(value) AS n FROM stats_daily WHERE day >= ? AND metric IN (${placeholders(metrics.length)}) GROUP BY metric`,
        utcDay(Math.min(...started.map((r) => r.starts_at))),
        ...metrics,
      )
    : [];
  const n = new Map(counts.map((c) => [c.metric, c.n]));
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    body: r.body,
    linkUrl: r.link_url,
    audience: r.audience,
    locale: r.locale,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    createdAt: r.created_at,
    cancelledAt: r.cancelled_at,
    push: !!r.push,
    pushedAt: r.pushed_at,
    views: n.get(viewMetric(r.id)) ?? 0,
    dismissals: n.get(dismissMetric(r.id)) ?? 0,
  }));
}

/** A device showed or dismissed a live banner (the web app reports each once per device). */
export async function announcementSeen(ctx: Ctx, id: string, event: "view" | "dismiss"): Promise<void> {
  const a = await one<{ starts_at: number; ends_at: number | null; cancelled_at: number | null }>(ctx.db.get("core"), "SELECT starts_at, ends_at, cancelled_at FROM announcements WHERE id = ?", id);
  if (!a || a.cancelled_at !== null || a.starts_at > ctx.now || (a.ends_at !== null && a.ends_at <= ctx.now)) throw new AppError("not_found");
  await ctx.realtime.bumpCounter(statCounterKey(utcDay(ctx.now), event === "view" ? viewMetric(id) : dismissMetric(id)), "views", 1);
}

/** Queue delays are capped at 12 hours; a later start re-queues the push job until it is due */
const MAX_DELAY_SEC = 12 * 3600;

async function schedulePush(ctx: Ctx, id: string, startsAt: number): Promise<void> {
  await ctx.jobs.dispatch({ type: "announcement.push", id }, { delaySeconds: Math.min(MAX_DELAY_SEC, Math.max(0, Math.ceil((startsAt - ctx.now) / 1000))) });
}

/**
 * One page of the accounts an announcement's push goes to: accounts with a push subscription, in its audience and
 * locale. The first page claims the announcement (pushed_at), so it is delivered once; null when it is not due
 * (re-queued), cancelled, ended or already delivered. Cursor = last account id.
 */
export async function announcementPushPage(
  ctx: Ctx,
  id: string,
  after: string | undefined,
  limit = 200,
): Promise<{ announcement: { title: string; body: string }; accounts: string[]; next: string | null } | null> {
  const core = ctx.db.primary("core");
  const a = await one<Row>(core, "SELECT * FROM announcements WHERE id = ?", id);
  if (!a || !a.push || a.cancelled_at !== null || (a.ends_at !== null && a.ends_at <= ctx.now)) return null;
  if (!after) {
    if (a.starts_at > ctx.now) {
      await schedulePush(ctx, id, a.starts_at);
      return null;
    }
    const claimed = await run(core, "UPDATE announcements SET pushed_at = ? WHERE id = ? AND pushed_at IS NULL", ctx.now, id);
    if (!claimed.meta.changes) return null;
  }
  const subs = await many<{ account_id: string }>(
    core,
    `SELECT DISTINCT account_id FROM push_subscriptions INDEXED BY push_subscriptions_account ${after ? "WHERE account_id > ?" : ""} ORDER BY account_id LIMIT ?`,
    ...(after ? [after] : []),
    limit,
  );
  const ids = subs.map((s) => s.account_id);
  const audience = ids.length
    ? await many<{ id: string }>(
        core,
        `SELECT id FROM accounts WHERE id IN (${placeholders(ids.length)}) AND status = 'active' AND kind = 'human'
           ${a.audience === "members" ? "AND tier > 0" : a.audience === "free" ? "AND tier = 0" : ""} ${a.locale ? "AND locale = ?" : ""}`,
        ...ids,
        ...(a.locale ? [a.locale] : []),
      )
    : [];
  return { announcement: { title: a.title, body: a.body }, accounts: audience.map((r) => r.id), next: ids.length === limit ? ids[ids.length - 1]! : null };
}

export async function saveAnnouncement(ctx: Ctx, actorId: string, id: string | null, a: AnnouncementInput): Promise<string> {
  if (a.endsAt !== null && a.endsAt <= a.startsAt) throw new AppError("bad_request");
  const db = ctx.db.primary("core");
  if (id) {
    // A push already delivered is not sent again, so turning it off or on after that changes nothing
    const r = await one<{ pushed_at: number | null }>(
      db,
      "UPDATE announcements SET title = ?, body = ?, link_url = ?, audience = ?, locale = ?, starts_at = ?, ends_at = ?, push = CASE WHEN pushed_at IS NULL THEN ? ELSE push END WHERE id = ? AND cancelled_at IS NULL RETURNING pushed_at",
      a.title, a.body, a.linkUrl, a.audience, a.locale, a.startsAt, a.endsAt, a.push ? 1 : 0, id,
    );
    if (!r) throw new AppError("not_found");
    if (a.push && r.pushed_at === null) await schedulePush(ctx, id, a.startsAt);
    return id;
  }
  const nid = newId(ctx.now);
  await run(
    db,
    "INSERT INTO announcements (id, title, body, link_url, audience, locale, starts_at, ends_at, push, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    nid, a.title, a.body, a.linkUrl, a.audience, a.locale, a.startsAt, a.endsAt, a.push ? 1 : 0, actorId, ctx.now,
  );
  if (a.push) await schedulePush(ctx, nid, a.startsAt);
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

/** Sets many overrides at once (copy import); the caller checks the keys. */
export async function importCopy(ctx: Ctx, actorId: string, items: Array<{ locale: string; key: string; value: string }>): Promise<void> {
  const db = ctx.db.primary("core");
  for (let i = 0; i < items.length; i += 50) {
    await batch(
      db,
      items.slice(i, i + 50).map((x) =>
        stmt(db, "INSERT INTO copy_overrides (locale, key, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(locale, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at", x.locale, x.key, x.value, actorId, ctx.now),
      ),
    );
  }
}

/** The caller checks the key against the bundled catalogs; a null value removes the override. */
export async function setCopy(ctx: Ctx, actorId: string, locale: string, key: string, value: string | null): Promise<void> {
  const db = ctx.db.primary("core");
  if (value === null) await run(db, "DELETE FROM copy_overrides WHERE locale = ? AND key = ?", locale, key);
  else await run(db, "INSERT INTO copy_overrides (locale, key, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(locale, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at", locale, key, value, actorId, ctx.now);
}
