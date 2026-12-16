/**
 * Web Push subscriptions and quiet hours. The jobs Worker sends (it holds the VAPID keys); this module decides what
 * to send to whom. During the recipient's quiet hours (in accounts.time_zone) pushes are not sent: with
 * push.quiet_digest one summary push is queued for the end of the window, otherwise they are dropped. In-app
 * notifications are unaffected either way.
 */
import type { PushSubscriptionKeys } from "@app/core";
import type { QuietHours, QuietHoursView } from "@app/contracts";
import { AppError } from "@app/core";
import { many, one, placeholders, run } from "@app/db";
import { notificationAllowed } from "../accounts/index.ts";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";

/** A browser keeps few subscriptions; more than this per account are oldest-first replaced */
const MAX_SUBSCRIPTIONS = 10;

export async function subscribe(ctx: Ctx, accountId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<void> {
  const db = ctx.db.get("core");
  // The endpoint identifies the browser: signing in as someone else on it moves the subscription.
  await run(
    db,
    `INSERT INTO push_subscriptions (endpoint, account_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET account_id = excluded.account_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at`,
    sub.endpoint, accountId, sub.keys.p256dh, sub.keys.auth, ctx.now,
  );
  await run(
    db,
    `DELETE FROM push_subscriptions WHERE account_id = ?1 AND endpoint NOT IN
       (SELECT endpoint FROM push_subscriptions INDEXED BY push_subscriptions_account WHERE account_id = ?1 ORDER BY created_at DESC LIMIT ?2)`,
    accountId, MAX_SUBSCRIPTIONS,
  );
}

export async function unsubscribe(ctx: Ctx, accountId: string, endpoint: string): Promise<void> {
  await run(ctx.db.get("core"), "DELETE FROM push_subscriptions WHERE endpoint = ? AND account_id = ?", endpoint, accountId);
}

/** The push service answered 404/410: the browser dropped these */
export async function removeGone(ctx: Ctx, endpoints: string[]): Promise<void> {
  if (endpoints.length) await run(ctx.db.get("core"), `DELETE FROM push_subscriptions WHERE endpoint IN (${placeholders(endpoints.length)})`, ...endpoints);
}

export async function quietHours(ctx: Ctx, accountId: string): Promise<QuietHoursView> {
  const r = await one<{ quiet_start: number | null; quiet_end: number | null; time_zone: string | null }>(ctx.db.get("core"), "SELECT quiet_start, quiet_end, time_zone FROM accounts WHERE id = ?", accountId);
  if (!r) throw new AppError("not_found");
  const on = r.quiet_start !== null && r.quiet_end !== null && r.quiet_start !== r.quiet_end;
  return { enabled: on, start: r.quiet_start ?? 22 * 60, end: r.quiet_end ?? 8 * 60, timeZone: r.time_zone };
}

export async function setQuietHours(ctx: Ctx, accountId: string, q: QuietHours): Promise<QuietHoursView> {
  const on = q.enabled && q.start !== q.end;
  await run(ctx.db.get("core"), "UPDATE accounts SET quiet_start = ?, quiet_end = ?, push_held_until = NULL WHERE id = ?", on ? q.start : null, on ? q.end : null, accountId);
  return quietHours(ctx, accountId);
}

/** Minutes after local midnight at `now` in `timeZone` */
export function localMinutes(now: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(now));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

/** When the quiet window around `now` ends, or null when `now` is outside it. Windows may wrap past midnight. */
export function quietUntil(now: number, timeZone: string, start: number, end: number): number | null {
  if (start === end) return null;
  const m = localMinutes(now, timeZone);
  const inside = start < end ? m >= start && m < end : m >= start || m < end;
  if (!inside) return null;
  const left = (end - m + 1440) % 1440;
  // Whole minutes: the window ends at the start of minute `end`
  return now - (now % 60_000) + left * 60_000;
}

export type PushPlan =
  | { action: "send"; subscriptions: PushSubscriptionKeys[]; locale: string; actor: { name: string; username: string | null } }
  | { action: "hold"; until: number }
  | { action: "drop" };

/**
 * What to do with a push for this notification. "hold" means a summary push was queued for `until` by this call
 * (only the first held push of a window queues one; later ones are dropped).
 */
export async function plan(ctx: Ctx, accountId: string, kind: string, actorId: string): Promise<PushPlan> {
  const core = ctx.db.get("core");
  const r = await one<{ notify_off: number; quiet_start: number | null; quiet_end: number | null; time_zone: string | null; locale: string; push_held_until: number | null }>(
    core,
    "SELECT notify_off, quiet_start, quiet_end, time_zone, locale, push_held_until FROM accounts WHERE id = ?",
    accountId,
  );
  if (!r || !notificationAllowed(r.notify_off, kind)) return { action: "drop" };
  const subs = await many<{ endpoint: string; p256dh: string; auth: string }>(core, "SELECT endpoint, p256dh, auth FROM push_subscriptions INDEXED BY push_subscriptions_account WHERE account_id = ?", accountId);
  if (!subs.length) return { action: "drop" };
  if (r.quiet_start !== null && r.quiet_end !== null) {
    const zone = r.time_zone ?? (await ctx.config.get<string>("ai.default_timezone", CONFIG_DEFAULTS["ai.default_timezone"]));
    const until = quietUntil(ctx.now, zone, r.quiet_start, r.quiet_end);
    if (until !== null) {
      if (!(await ctx.config.get<boolean>("push.quiet_digest", CONFIG_DEFAULTS["push.quiet_digest"]))) return { action: "drop" };
      const held = await run(core, "UPDATE accounts SET push_held_until = ? WHERE id = ? AND (push_held_until IS NULL OR push_held_until < ?)", until, accountId, ctx.now);
      return held.meta.changes ? { action: "hold", until } : { action: "drop" };
    }
  }
  const actor = actorId ? await one<{ display_name: string; username: string | null }>(core, "SELECT display_name, username FROM accounts WHERE id = ?", actorId) : null;
  return { action: "send", subscriptions: subs, locale: r.locale, actor: { name: actor?.display_name ?? "", username: actor?.username ?? null } };
}

/**
 * The summary push at the end of a quiet window. Returns the subscriptions to send it to, a new time when the window
 * has not ended yet (a queue delay is capped at 12 hours), or nothing.
 */
export async function digest(ctx: Ctx, accountId: string): Promise<{ subscriptions: PushSubscriptionKeys[]; locale: string } | { until: number } | null> {
  const core = ctx.db.get("core");
  const r = await one<{ quiet_start: number | null; quiet_end: number | null; time_zone: string | null; locale: string }>(core, "SELECT quiet_start, quiet_end, time_zone, locale FROM accounts WHERE id = ?", accountId);
  if (!r) return null;
  if (r.quiet_start !== null && r.quiet_end !== null) {
    const zone = r.time_zone ?? (await ctx.config.get<string>("ai.default_timezone", CONFIG_DEFAULTS["ai.default_timezone"]));
    const until = quietUntil(ctx.now, zone, r.quiet_start, r.quiet_end);
    if (until !== null) {
      await run(core, "UPDATE accounts SET push_held_until = ? WHERE id = ?", until, accountId);
      return { until };
    }
  }
  await run(core, "UPDATE accounts SET push_held_until = NULL WHERE id = ?", accountId);
  const subscriptions = await many<{ endpoint: string; p256dh: string; auth: string }>(core, "SELECT endpoint, p256dh, auth FROM push_subscriptions INDEXED BY push_subscriptions_account WHERE account_id = ?", accountId);
  return subscriptions.length ? { subscriptions, locale: r.locale } : null;
}

/** Where tapping a push opens the app */
export function pushUrl(kind: string, subjectId: string, actorUsername: string | null): string {
  if (kind === "message") return `/messages/${encodeURIComponent(subjectId)}`;
  if ((kind === "follow" || kind === "follow_accepted") && actorUsername) return `/u/${actorUsername}`;
  if (kind === "like" || kind === "reply" || kind === "mention" || kind === "repost") return `/p/${encodeURIComponent(subjectId)}`;
  if (kind === "heat_pool_paid") return "/wallet";
  return "/notifications";
}
