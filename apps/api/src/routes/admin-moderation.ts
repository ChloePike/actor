import { AdminAppealQuery, AdminSeriesQuery, BlockQuery, ContentAction, ReportQuery, DecideAppeal, DoneReportQuery, ModeratedKind, PageQuery, ResolveReport, ReviewBlock, parseMessageReportId, type AdminAppealView, type AdminSeriesView, type DoneReportView, type DramaPriceBounds, type ModerationBlockView, type ModerationCounts, type Page, type ReportView } from "@app/contracts";
import { MediaKind } from "@app/contracts/realtime";
import { AppError } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as drama from "@app/domain/drama";
import * as moderation from "@app/domain/moderation";
import type { Context } from "hono";
import * as v from "valibot";
import { router, type AppEnv } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { staffOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

/**
 * Reported chat messages and groups are stored only in their Conversation Durable Object, so the domain queue leaves
 * their target empty and it is filled here with one RPC per reported message or group on the page.
 */
async function withChats(c: Context<AppEnv>, items: ReportView[]): Promise<ReportView[]> {
  const ctx = c.get("ctx");
  const loaded = await Promise.all(
    items.map(async (r) => {
      if (r.target) return null;
      if (r.subject === "group") return { group: await c.env.CONVERSATION.getByName(r.subjectId).reportedGroup(r.reporterId) };
      const ref = r.subject === "message" ? parseMessageReportId(r.subjectId) : null;
      return ref ? { message: await c.env.CONVERSATION.getByName(ref.conversationId).reportedMessage(ref.messageId, r.reporterId) } : null;
    }),
  );
  // An image an AI block took out of the message is shown from quarantine while its objects are held there
  const heldImages = loaded.map((l) => l?.message?.held.find((x) => x.kind === MediaKind.IMAGE)?.key ?? null);
  const [names, held] = await Promise.all([
    accounts.usernames(
      ctx,
      loaded.flatMap((l) => (l?.message ? [l.message.senderId] : l?.group ? [...(l.group.ownerId ? [l.group.ownerId] : []), ...l.group.lines.map((x) => x.senderId)] : [])),
    ),
    moderation.quarantined(ctx, heldImages.filter((k): k is string => !!k)),
  ]);
  const quarantineUrls = await Promise.all(heldImages.map((k) => (k && held.has(k) ? ctx.media.quarantineUrl(k) : null)));
  const author = (id: string | null) => (id ? { id, username: names.get(id) ?? null } : null);
  return items.map((r, i): ReportView => {
    const l = loaded[i];
    if (l?.message) {
      const m = l.message;
      const image = m.media.find((x) => x.kind === MediaKind.IMAGE);
      const mediaUrl = image ? ctx.media.publicUrl(image.key) : (quarantineUrls[i] ?? null);
      return { ...r, target: { kind: "message", id: r.subjectId, author: author(m.senderId), text: m.text, mediaUrl, removed: false } };
    }
    if (l?.group) {
      const g = l.group;
      return {
        ...r,
        target: {
          kind: "group",
          id: r.subjectId,
          author: author(g.ownerId),
          text: g.name,
          mediaUrl: g.avatarKey ? ctx.media.publicUrl(g.avatarKey) : null,
          excerpt: g.lines.map((x) => ({ username: names.get(x.senderId) ?? null, text: x.text })),
          removed: g.removed,
        },
      };
    }
    return r;
  });
}

export const adminModerationRoutes = router()
  .get("/reports", async (c) => {
    staffOf(c);
    const { cursor, limit, reason, q } = query(c, ReportQuery);
    const page = await moderation.queue(c.get("ctx"), cursor, limit, { reason, q: q || undefined });
    return c.json({ ...page, items: await withChats(c, page.items) });
  })
  // Closed reports; chat targets are not loaded from their Conversation objects here
  .get("/reports/done", async (c) => {
    staffOf(c);
    const { status, cursor, limit } = query(c, DoneReportQuery);
    return c.json((await moderation.doneReports(c.get("ctx"), status, cursor, limit)) satisfies Page<DoneReportView>);
  })
  .get("/moderation/counts", async (c) => {
    staffOf(c);
    return c.json((await moderation.counts(c.get("ctx"))) satisfies ModerationCounts);
  })
  .get("/moderation/blocks", async (c) => {
    staffOf(c);
    const { status, label, cursor, limit } = query(c, BlockQuery);
    return c.json((await moderation.blocks(c.get("ctx"), status === "all" ? null : status, cursor, limit, label)) satisfies Page<ModerationBlockView>);
  })
  .post("/moderation/blocks/:id", async (c) => {
    const me = staffOf(c);
    const { action } = await body(c, ReviewBlock);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const r = await moderation.reviewBlock(ctx, me.id, id, action);
    // A chat image waits in its Conversation object until the block is overturned
    if (r.message) await c.env.CONVERSATION.getByName(r.message.conversationId).restoreMedia(r.message.messageId, r.message.key);
    await audit(ctx.db.primary("core"), me.id, `block.${action}`, id, null);
    return c.body(null, 204);
  })
  .post("/reports/:id", async (c) => {
    const me = staffOf(c);
    const { action } = await body(c, ResolveReport);
    const ctx = c.get("ctx");
    await moderation.resolve(ctx, c.req.param("id"), action);
    await audit(ctx.db.primary("core"), me.id, `report.${action}`, c.req.param("id"), null);
    return c.body(null, 204);
  })
  // Current price bounds for the drama rules editor; saved like any config key ("drama.pricing_bounds").
  .get("/series/rules", async (c) => {
    staffOf(c);
    return c.json((await drama.priceBounds(c.get("ctx"))) satisfies DramaPriceBounds);
  })
  // Drama list for takedowns; removal and restore go through /content/series/:id like any moderated item.
  .get("/series", async (c) => {
    staffOf(c);
    const { status, q, cursor } = query(c, AdminSeriesQuery);
    return c.json((await drama.adminList(c.get("ctx"), status, cursor, limitOf(c, 50, 100), q)) satisfies Page<AdminSeriesView>);
  })
  .post("/series/:id/reports/dismiss", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    const n = await moderation.dismissSeriesReports(ctx, c.req.param("id"));
    await audit(ctx.db.primary("core"), me.id, "series.reports_dismissed", c.req.param("id"), { n });
    return c.body(null, 204);
  })
  // A group lives in its Conversation Durable Object: the object refuses everything while removed, D1 keeps the reports.
  .post("/content/group/:id", async (c) => {
    const me = staffOf(c);
    const { action, reason } = await body(c, ContentAction);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const r = await c.env.CONVERSATION.getByName(id).setRemoved(action === "remove");
    if (!r) throw new AppError("not_found");
    if (r.changed) await moderation.groupRemoved(ctx, id, r.ownerId, action === "remove", reason);
    await audit(ctx.db.primary("core"), me.id, `group.${action}`, id, null);
    return c.body(null, 204);
  })
  .post("/content/:kind/:id", async (c) => {
    const me = staffOf(c);
    const kind = v.safeParse(ModeratedKind, c.req.param("kind"));
    if (!kind.success) throw new AppError("not_found");
    const { action, reason } = await body(c, ContentAction);
    const ctx = c.get("ctx");
    await moderation.setRemoved(ctx, kind.output, c.req.param("id"), action === "remove", reason);
    await audit(ctx.db.primary("core"), me.id, `${kind.output}.${action}`, c.req.param("id"), null);
    return c.body(null, 204);
  })
  .get("/appeals", async (c) => {
    staffOf(c);
    const f = query(c, AdminAppealQuery);
    const ctx = c.get("ctx");
    // An unknown account matches nothing rather than everything
    const accountId = f.account?.trim() ? ((await accounts.resolveRef(ctx, f.account))?.id ?? "-") : null;
    return c.json((await moderation.adminAppeals(ctx, { status: f.status, accountId }, f.cursor, limitOf(c, 50, 100))) satisfies Page<AdminAppealView>);
  })
  .post("/appeals/:id", async (c) => {
    const me = staffOf(c);
    const { outcome, note } = await body(c, DecideAppeal);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const r = await moderation.decideAppeal(ctx, me.id, id, outcome, note?.trim() || null);
    // A group lives in its Conversation object; restoring it there does not record a new takedown.
    if (r.restoreGroup) await c.env.CONVERSATION.getByName(r.restoreGroup).setRemoved(false);
    if (r.restoreMessage) await c.env.CONVERSATION.getByName(r.restoreMessage.conversationId).restoreMedia(r.restoreMessage.messageId, r.restoreMessage.key);
    await audit(ctx.db.primary("core"), me.id, `appeal.${outcome}`, id, { decision: r.penaltyId, account: r.accountId, note: note?.trim() || null });
    return c.body(null, 204);
  });
