import {
  AdminCharacterQuery,
  AdminContentQuery,
  AdminGrantPoints,
  AdminSetTier,
  AdminSubscriptionQuery,
  AnnouncementInput,
  CHARTS,
  CopyImport,
  CopyOverrideInput,
  CostQuery,
  CreateFeaturedSlot,
  CreateOfficialCharacter,
  DashboardExportQuery,
  DashboardQuery,
  FEATURED_PLACEMENTS,
  RANKED_CHARTS,
  ReserveUsername,
  SetChartHidden,
  SetNsfw,
  SetOfficial,
  SetPaused,
  SetSeriesCategories,
  SetStaffRole,
  TipLedgerQuery,
  HeatMonth,
  ADMIN_CONTENT_KINDS,
  type AdminSubscriptionView,
  type ChartEntryView,
  type HeatPoolAllocationView,
  type HeatPoolRunView,
  type MessageLedgerRow,
  type Page,
  type StaffInboxCount,
  type StaffList,
  type StaffNoticeView,
  type TipLedgerRow,
} from "@app/contracts";
import { AppError } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as auth from "@app/domain/auth";
import * as analytics from "@app/domain/analytics";
import * as characters from "@app/domain/characters";
import * as commerce from "@app/domain/commerce";
import * as creator from "@app/domain/creator";
import { CONFIG_DEFAULTS } from "@app/domain/config";
import * as drama from "@app/domain/drama";
import * as featured from "@app/domain/featured";
import * as moderation from "@app/domain/moderation";
import * as system from "@app/domain/system";
import { many, placeholders } from "@app/db";
import { LOCALES, type Locale } from "@app/i18n";
import type { Context } from "hono";
import { stream } from "hono/streaming";
import * as v from "valibot";
import { router, type AppEnv } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { staffOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

/** Admin console modules: dashboard, accounts extras, Characters, content, settlement, models and costs, staff inbox, system. */

const MAX_RANGE_DAYS = 92;
const MAX_EXPORT_DAYS = 366;

function param<S extends v.GenericSchema>(c: Context<AppEnv>, name: string, schema: S): v.InferOutput<S> {
  const r = v.safeParse(schema, c.req.param(name));
  if (!r.success) throw new AppError("not_found");
  return r.output;
}

/** An account by id or @username, or 404 */
async function accountRef(c: Context<AppEnv>, ref: string) {
  const a = await accounts.resolveRef(c.get("ctx"), ref);
  if (!a) throw new AppError("not_found");
  return a;
}

/** CSV of the tip or paid message ledger with the page's filters (up to 50,000 rows) */
async function ledgerExport(c: Context<AppEnv>, kind: "tips" | "messages") {
  staffOf(c);
  const f = query(c, TipLedgerQuery);
  const ctx = c.get("ctx");
  const who = f.account ? await accounts.resolveRef(ctx, f.account) : null;
  if (f.account && !who) throw new AppError("not_found");
  c.header("content-type", "text/csv; charset=utf-8");
  c.header("content-disposition", `attachment; filename="${kind}.csv"`);
  return stream(
    c,
    async (s) => {
      for await (const chunk of commerce.ledgerCsv(ctx, kind, { days: Number(f.days), accountId: who?.id }, 50_000)) await s.write(chunk);
    },
    (e) => ctx.log.error(`${kind} export failed`, { err: String(e) }),
  );
}

export const adminConsoleRoutes = router()
  // ---------- Dashboard ----------
  .get("/dashboard", async (c) => {
    staffOf(c);
    const { from, to } = query(c, DashboardQuery);
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!(days >= 0 && days < MAX_RANGE_DAYS)) throw new AppError("bad_request");
    return c.json(await analytics.dashboard(c.get("ctx"), from, to));
  })
  .get("/dashboard/export", async (c) => {
    staffOf(c);
    const { table, from, to } = query(c, DashboardExportQuery);
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!(days >= 0 && days < MAX_EXPORT_DAYS)) throw new AppError("bad_request");
    const ctx = c.get("ctx");
    c.header("content-type", "text/csv; charset=utf-8");
    c.header("content-disposition", `attachment; filename="${table}_${from}_${to}.csv"`);
    return stream(
      c,
      async (s) => {
        for await (const chunk of analytics.exportCsv(ctx, table, from, to)) await s.write(chunk);
      },
      (e) => ctx.log.error("export failed", { table, err: String(e) }),
    );
  })

  // Effective values of config keys (stored, else the default) and the shipped defaults, read from the primary for the dedicated editors
  .get("/config-values", async (c) => {
    staffOf(c);
    const keys = (c.req.query("keys") ?? "").split(",").filter(Boolean).slice(0, 50);
    if (!keys.length) return c.json({ values: {}, defaults: {} });
    const rows = await many<{ key: string; value: string }>(c.get("ctx").db.primary("core"), `SELECT key, value FROM config WHERE key IN (${placeholders(keys.length)})`, ...keys);
    const stored = new Map(rows.map((r) => [r.key, JSON.parse(r.value) as unknown]));
    const defaults = CONFIG_DEFAULTS as Record<string, unknown>;
    return c.json({
      values: Object.fromEntries(keys.map((k) => [k, stored.has(k) ? stored.get(k) : (defaults[k] ?? null)])),
      defaults: Object.fromEntries(keys.map((k) => [k, defaults[k] ?? null])),
    } satisfies { values: Record<string, unknown>; defaults: Record<string, unknown> });
  })

  // ---------- Accounts ----------
  .post("/accounts/:id/points", async (c) => {
    const me = staffOf(c);
    const { points, note } = await body(c, AdminGrantPoints);
    const key = c.req.header("idempotency-key");
    if (!key) throw new AppError("bad_request");
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    if (!(await accounts.adminDetail(ctx, id))) throw new AppError("not_found");
    await commerce.adminGrant(ctx, me.id, id, points, key);
    await audit(ctx.db.primary("core"), me.id, "account.points", id, { points, note });
    return c.body(null, 204);
  })
  .put("/accounts/:id/tier", async (c) => {
    const me = staffOf(c);
    const { tier, days, note } = await body(c, AdminSetTier);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const before = await accounts.adminDetail(ctx, id);
    if (!before || before.kind !== "human") throw new AppError("not_found");
    const after = await commerce.adminSetTier(ctx, id, tier, days);
    await audit(ctx.db.primary("core"), me.id, "account.tier", id, { from: before.tier, to: after, days: days ?? null, note: note ?? null });
    return c.json({ tier: after });
  })
  .get("/reserved-usernames", async (c) => {
    staffOf(c);
    return c.json(await accounts.reservedNames(c.get("ctx"), c.req.query("q") ?? "", c.req.query("cursor"), limitOf(c, 50, 100)));
  })
  .put("/reserved-usernames", async (c) => {
    const me = staffOf(c);
    const { name, note } = await body(c, ReserveUsername);
    const ctx = c.get("ctx");
    await accounts.reserve(ctx, me.id, name, note ?? null);
    await audit(ctx.db.primary("core"), me.id, "username.reserve", name, note ?? null);
    return c.body(null, 204);
  })
  .delete("/reserved-usernames/:name", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    const name = c.req.param("name").toLowerCase();
    await accounts.release(ctx, name);
    await audit(ctx.db.primary("core"), me.id, "username.release", name, null);
    return c.body(null, 204);
  })

  // ---------- Characters ----------
  .get("/characters", async (c) => {
    staffOf(c);
    const f = query(c, AdminCharacterQuery);
    return c.json(await characters.adminList(c.get("ctx"), f, limitOf(c, 50, 100)));
  })
  .put("/characters/:id/paused", async (c) => {
    const me = staffOf(c);
    const { paused } = await body(c, SetPaused);
    const ctx = c.get("ctx");
    await characters.setPaused(ctx, c.req.param("id"), paused);
    await audit(ctx.db.primary("core"), me.id, "character.paused", c.req.param("id"), paused);
    return c.body(null, 204);
  })
  .put("/characters/:id/official", async (c) => {
    const me = staffOf(c);
    const { official } = await body(c, SetOfficial);
    const ctx = c.get("ctx");
    await characters.setOfficial(ctx, c.req.param("id"), official);
    await audit(ctx.db.primary("core"), me.id, "character.official", c.req.param("id"), official);
    return c.body(null, 204);
  })
  .post("/characters", async (c) => {
    const me = staffOf(c);
    const input = await body(c, CreateOfficialCharacter);
    const ctx = c.get("ctx");
    const id = await characters.createOfficial(ctx, me.id, input);
    await audit(ctx.db.primary("core"), me.id, "character.create_official", id, { username: input.username });
    return c.json({ id }, 201);
  })

  // ---------- Content ----------
  .get("/content", async (c) => {
    staffOf(c);
    const f = query(c, AdminContentQuery);
    return c.json(await moderation.searchContent(c.get("ctx"), f, limitOf(c, 50, 100)));
  })
  .put("/content/:kind/:id/nsfw", async (c) => {
    const me = staffOf(c);
    const kind = param(c, "kind", v.picklist(ADMIN_CONTENT_KINDS));
    const { nsfw, notify } = await body(c, SetNsfw);
    const ctx = c.get("ctx");
    await moderation.setNsfw(ctx, kind, c.req.param("id"), nsfw, notify);
    await audit(ctx.db.primary("core"), me.id, `${kind}.nsfw`, c.req.param("id"), nsfw);
    return c.body(null, 204);
  })
  .get("/featured", async (c) => {
    staffOf(c);
    const { placement } = query(c, v.object({ placement: v.picklist(FEATURED_PLACEMENTS) }));
    return c.json({ items: await featured.slots(c.get("ctx"), placement) });
  })
  .post("/featured", async (c) => {
    const me = staffOf(c);
    const input = await body(c, CreateFeaturedSlot);
    const ctx = c.get("ctx");
    const id = await featured.addSlot(ctx, me.id, input);
    await audit(ctx.db.primary("core"), me.id, "featured.add", id, input);
    await ctx.jobs.dispatch({ type: "public.lists", scope: "featured" });
    return c.json({ id }, 201);
  })
  .delete("/featured/:id", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    await featured.removeSlot(ctx, c.req.param("id"));
    await audit(ctx.db.primary("core"), me.id, "featured.remove", c.req.param("id"), null);
    await ctx.jobs.dispatch({ type: "public.lists", scope: "featured" });
    return c.body(null, 204);
  })
  .get("/charts/:chart/ranking", async (c) => {
    staffOf(c);
    return c.json((await featured.ranking(c.get("ctx"), param(c, "chart", v.picklist(RANKED_CHARTS)), c.req.query("cursor"), limitOf(c, 30, 100))) satisfies Page<ChartEntryView>);
  })
  .get("/charts/:chart/hidden", async (c) => {
    staffOf(c);
    return c.json({ items: await featured.hidden(c.get("ctx"), param(c, "chart", v.picklist(CHARTS))) });
  })
  .put("/charts/:chart/:id", async (c) => {
    const me = staffOf(c);
    const chart = param(c, "chart", v.picklist(CHARTS));
    const { hidden, pinned } = await body(c, SetChartHidden);
    if (hidden === undefined && pinned === undefined) throw new AppError("bad_request");
    const ctx = c.get("ctx");
    // Account charts also take "@username"
    const id = chart !== "drama" && c.req.param("id").startsWith("@") ? (await accountRef(c, c.req.param("id"))).id : c.req.param("id");
    if (hidden !== undefined) {
      await featured.setHidden(ctx, me.id, chart, id, hidden);
      await audit(ctx.db.primary("core"), me.id, "chart.hidden", `${chart}:${id}`, hidden);
    await ctx.jobs.dispatch({ type: "public.lists", scope: "charts" });
    }
    if (pinned !== undefined) {
      await featured.setPinned(ctx, me.id, chart, id, pinned);
      await audit(ctx.db.primary("core"), me.id, "chart.pinned", `${chart}:${id}`, pinned);
    await ctx.jobs.dispatch({ type: "public.lists", scope: "charts" });
    }
    return c.body(null, 204);
  })
  .get("/drama/categories/:key", async (c) => {
    staffOf(c);
    return c.json({ items: await drama.categoryAssignments(c.get("ctx"), c.req.param("key")) });
  })
  .get("/series/:id/categories", async (c) => {
    staffOf(c);
    return c.json({ categories: await drama.seriesCategories(c.get("ctx"), c.req.param("id")) });
  })
  .put("/series/:id/categories", async (c) => {
    const me = staffOf(c);
    const { categories } = await body(c, SetSeriesCategories);
    const ctx = c.get("ctx");
    await drama.setSeriesCategories(ctx, c.req.param("id"), categories);
    await audit(ctx.db.primary("core"), me.id, "series.categories", c.req.param("id"), categories);
    await ctx.jobs.dispatch({ type: "public.lists", scope: "featured" });
    return c.body(null, 204);
  })

  // ---------- Subscriptions and settlement ----------
  .get("/subscriptions", async (c) => {
    staffOf(c);
    const f = query(c, AdminSubscriptionQuery);
    const ctx = c.get("ctx");
    const who = f.account ? await accounts.resolveRef(ctx, f.account) : null;
    if (f.account && !who) return c.json({ items: [], next: null } satisfies Page<AdminSubscriptionView>);
    const page = await commerce.adminSubscriptions(ctx, { status: f.status, accountId: who?.id, provider: f.provider || undefined, cursor: f.cursor }, limitOf(c, 50, 100));
    const names = await accounts.usernames(ctx, page.items.map((s) => s.accountId));
    return c.json({
      items: page.items.map(({ accountId, ...s }) => ({ ...s, account: { id: accountId, username: names.get(accountId) ?? null } })),
      next: page.next,
    } satisfies Page<AdminSubscriptionView>);
  })
  .get("/subscriptions/summary", async (c) => {
    staffOf(c);
    return c.json(await commerce.subscriptionSummary(c.get("ctx")));
  })
  // Stops a member's auto-renewal at once at the provider; paid periods run to their end (refunds go through Orders)
  .post("/memberships/:id/cancel", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    await commerce.stopMembership(ctx, c.req.param("id"));
    await audit(ctx.db.primary("core"), me.id, "membership.cancel", c.req.param("id"), null);
    return c.body(null, 204);
  })
  // ---------- Creator heat pool ----------
  .get("/heat-pool/runs", async (c) => {
    staffOf(c);
    return c.json((await creator.heatRuns(c.get("ctx"), c.req.query("cursor") || undefined, limitOf(c, 24, 100))) satisfies Page<HeatPoolRunView>);
  })
  .get("/heat-pool/runs/:month", async (c) => {
    staffOf(c);
    const ctx = c.get("ctx");
    const month = param(c, "month", HeatMonth);
    const r = await creator.heatRun(ctx, month);
    if (!r) throw new AppError("not_found");
    const allocations = await creator.heatAllocations(ctx, month, c.req.query("cursor") || undefined, limitOf(c, 50, 100), (ids) => accounts.usernames(ctx, ids));
    return c.json({ run: r, allocations } satisfies { run: HeatPoolRunView; allocations: Page<HeatPoolAllocationView> });
  })
  .get("/heat-pool/runs/:month/export", async (c) => {
    staffOf(c);
    const ctx = c.get("ctx");
    const month = param(c, "month", HeatMonth);
    c.header("content-type", "text/csv; charset=utf-8");
    c.header("content-disposition", `attachment; filename="heat_pool_${month}.csv"`);
    return stream(
      c,
      async (s) => {
        for await (const chunk of creator.heatAllocationsCsv(ctx, month)) await s.write(chunk);
      },
      (e) => ctx.log.error("heat pool export failed", { month, err: String(e) }),
    );
  })
  // Rerun of a failed month (or one that never ran); the job pays only what is still unpaid
  .post("/heat-pool/runs/:month", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    const month = param(c, "month", HeatMonth);
    await creator.requestHeatRun(ctx, month);
    await audit(ctx.db.primary("core"), me.id, "heat_pool.run", month, null);
    return c.body(null, 202);
  })
  .get("/tips/export", (c) => ledgerExport(c, "tips"))
  .get("/messages/export", (c) => ledgerExport(c, "messages"))
  .get("/messages", async (c) => {
    staffOf(c);
    const f = query(c, TipLedgerQuery);
    const ctx = c.get("ctx");
    const who = f.account ? await accounts.resolveRef(ctx, f.account) : null;
    if (f.account && !who) return c.json({ items: [], next: null } satisfies Page<MessageLedgerRow>);
    const page = await commerce.messageLedger(ctx, { days: Number(f.days), accountId: who?.id, cursor: f.cursor }, limitOf(c, 50, 100));
    const names = await accounts.usernames(ctx, page.items.flatMap((t) => [t.fromId, t.toId]));
    return c.json({
      items: page.items.map(({ fromId, toId, ...t }) => ({ ...t, from: { id: fromId, username: names.get(fromId) ?? null }, to: { id: toId, username: names.get(toId) ?? null } })),
      next: page.next,
    } satisfies Page<MessageLedgerRow>);
  })
  .get("/tips", async (c) => {
    staffOf(c);
    const f = query(c, TipLedgerQuery);
    const ctx = c.get("ctx");
    const who = f.account ? await accounts.resolveRef(ctx, f.account) : null;
    if (f.account && !who) return c.json({ items: [], next: null } satisfies Page<TipLedgerRow>);
    const page = await commerce.tipLedger(ctx, { days: Number(f.days), accountId: who?.id, cursor: f.cursor }, limitOf(c, 50, 100));
    const names = await accounts.usernames(ctx, page.items.flatMap((t) => [t.fromId, t.toId]));
    return c.json({
      items: page.items.map(({ fromId, toId, ...t }) => ({ ...t, from: { id: fromId, username: names.get(fromId) ?? null }, to: { id: toId, username: names.get(toId) ?? null } })),
      next: page.next,
    } satisfies Page<TipLedgerRow>);
  })

  // ---------- Models and costs ----------
  .get("/costs", async (c) => {
    staffOf(c);
    const { from, to } = query(c, CostQuery);
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!(days >= 0 && days < MAX_RANGE_DAYS)) throw new AppError("bad_request");
    return c.json(await analytics.costReport(c.get("ctx"), from, to));
  })
  .post("/costs/alerts/:day/:scope/dismiss", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    await analytics.dismissAlert(ctx, c.req.param("day"), c.req.param("scope"));
    await audit(ctx.db.primary("core"), me.id, "cost_alert.dismiss", `${c.req.param("day")}:${c.req.param("scope")}`, null);
    return c.body(null, 204);
  })

  // ---------- Staff inbox ----------
  .get("/inbox", async (c) => {
    const me = staffOf(c);
    const { cursor } = query(c, v.object({ cursor: v.optional(v.string()) }));
    return c.json((await system.staffInbox(c.get("ctx"), me, cursor, limitOf(c, 30, 100))) satisfies Page<StaffNoticeView>);
  })
  .get("/inbox/unread", async (c) => {
    const me = staffOf(c);
    return c.json({ unread: await system.staffUnread(c.get("ctx"), me) } satisfies StaffInboxCount);
  })
  .post("/inbox/read", async (c) => {
    const me = staffOf(c);
    await system.markStaffInboxRead(c.get("ctx"), me.id);
    return c.body(null, 204);
  })

  // ---------- System ----------
  .get("/staff", async (c) => {
    staffOf(c);
    const ctx = c.get("ctx");
    return c.json({ items: await accounts.staff(ctx), require2fa: await auth.requires2fa(ctx) } satisfies StaffList);
  })
  // Lost authenticator and recovery codes: an admin clears another staff member's factors (never their own)
  .delete("/staff/:id/2fa", async (c) => {
    const me = staffOf(c);
    const id = c.req.param("id");
    if (id === me.id) throw new AppError("forbidden");
    const ctx = c.get("ctx");
    await auth.staffAccount(ctx, id);
    await auth.resetFactors(ctx, id);
    await audit(ctx.db.primary("core"), me.id, "staff.2fa_reset", id, null);
    return c.body(null, 204);
  })
  .put("/staff", async (c) => {
    const me = staffOf(c);
    const input = await body(c, SetStaffRole);
    const ctx = c.get("ctx");
    const target = await accountRef(c, input.account);
    const { from } = await accounts.setStaffRole(ctx, me.id, target.id, input.role);
    await audit(ctx.db.primary("core"), me.id, "staff.role", target.id, { from, to: input.role });
    return c.body(null, 204);
  })
  .get("/announcements", async (c) => {
    staffOf(c);
    return c.json({ items: await system.announcements(c.get("ctx")) });
  })
  .post("/announcements", async (c) => {
    const me = staffOf(c);
    const input = await body(c, AnnouncementInput);
    const ctx = c.get("ctx");
    const id = await system.saveAnnouncement(ctx, me.id, null, input);
    await audit(ctx.db.primary("core"), me.id, "announcement.create", id, input);
    await ctx.jobs.dispatch({ type: "public.lists", scope: "announcements" });
    return c.json({ id }, 201);
  })
  .put("/announcements/:id", async (c) => {
    const me = staffOf(c);
    const input = await body(c, AnnouncementInput);
    const ctx = c.get("ctx");
    await system.saveAnnouncement(ctx, me.id, c.req.param("id"), input);
    await audit(ctx.db.primary("core"), me.id, "announcement.update", c.req.param("id"), input);
    await ctx.jobs.dispatch({ type: "public.lists", scope: "announcements" });
    return c.body(null, 204);
  })
  .delete("/announcements/:id", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    await system.cancelAnnouncement(ctx, c.req.param("id"));
    await audit(ctx.db.primary("core"), me.id, "announcement.cancel", c.req.param("id"), null);
    await ctx.jobs.dispatch({ type: "public.lists", scope: "announcements" });
    return c.body(null, 204);
  })
  .get("/copy", async (c) => {
    staffOf(c);
    return c.json({ items: await system.copyOverrides(c.get("ctx")) });
  })
  .put("/copy", async (c) => {
    const me = staffOf(c);
    const { locale, key, value } = await body(c, CopyOverrideInput);
    if (!(locale in LOCALES) || !(key in LOCALES[locale as Locale].catalog)) throw new AppError("bad_request");
    const ctx = c.get("ctx");
    const before = (await system.copyOverrides(ctx)).find((o) => o.locale === locale && o.key === key)?.value ?? null;
    await system.setCopy(ctx, me.id, locale, key, value);
    await audit(ctx.db.primary("core"), me.id, "copy.set", `${locale}:${key}`, { from: before, to: value });
    await ctx.jobs.dispatch({ type: "public.lists", scope: "copy" });
    return c.body(null, 204);
  })
  // Import of an export: every key must exist in the bundled catalog of its locale, else nothing is saved
  .put("/copy/import", async (c) => {
    const me = staffOf(c);
    const input = await body(c, CopyImport);
    const items = Object.entries(input).flatMap(([locale, values]) => Object.entries(values).map(([key, value]) => ({ locale, key, value })));
    if (!items.length || items.length > 2000) throw new AppError("bad_request");
    if (items.some((x) => !(x.locale in LOCALES) || !(x.key in LOCALES[x.locale as Locale].catalog))) throw new AppError("bad_request");
    const ctx = c.get("ctx");
    await system.importCopy(ctx, me.id, items);
    await audit(ctx.db.primary("core"), me.id, "copy.import", String(items.length), { locales: Object.keys(input) });
    await ctx.jobs.dispatch({ type: "public.lists", scope: "copy" });
    return c.body(null, 204);
  });
