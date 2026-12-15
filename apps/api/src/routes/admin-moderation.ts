import { AdminSeriesQuery, ContentAction, ModeratedKind, PageQuery, ResolveReport, parseMessageReportId, type AdminSeriesView, type DramaPriceBounds, type Page, type ReportView } from "@app/contracts";
import { MediaKind } from "@app/contracts/realtime";
import { AppError } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as drama from "@app/domain/drama";
import * as moderation from "@app/domain/moderation";
import type { Context } from "hono";
import * as v from "valibot";
import { router, type AppEnv } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { adminOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

/**
 * Reported chat messages are stored only in their Conversation Durable Object, so the domain queue leaves their
 * target empty and it is filled here with one RPC per reported message on the page.
 */
async function withMessages(c: Context<AppEnv>, items: ReportView[]): Promise<ReportView[]> {
  const ctx = c.get("ctx");
  const loaded = await Promise.all(
    items.map(async (r) => {
      const ref = r.subject === "message" && !r.target ? parseMessageReportId(r.subjectId) : null;
      return ref ? c.env.CONVERSATION.getByName(ref.conversationId).reportedMessage(ref.messageId, r.reporterId) : null;
    }),
  );
  const names = await accounts.usernames(ctx, loaded.flatMap((m) => (m ? [m.senderId] : [])));
  return items.map((r, i) => {
    const m = loaded[i];
    if (!m) return r;
    const image = m.media.find((x) => x.kind === MediaKind.IMAGE);
    return { ...r, target: { kind: "message", id: r.subjectId, author: { id: m.senderId, username: names.get(m.senderId) ?? null }, text: m.text, mediaUrl: image ? ctx.media.publicUrl(image.key) : null, removed: false } };
  });
}

export const adminModerationRoutes = router()
  .get("/reports", async (c) => {
    adminOf(c, "moderator");
    const { cursor, limit } = query(c, PageQuery);
    const page = await moderation.queue(c.get("ctx"), cursor, limit);
    return c.json({ ...page, items: await withMessages(c, page.items) });
  })
  .get("/moderation/blocks", async (c) => {
    adminOf(c, "moderator");
    const { cursor, limit } = query(c, PageQuery);
    return c.json(await moderation.blocks(c.get("ctx"), cursor, limit));
  })
  .post("/reports/:id", async (c) => {
    const me = adminOf(c, "moderator");
    const { action } = await body(c, ResolveReport);
    const ctx = c.get("ctx");
    await moderation.resolve(ctx, c.req.param("id"), action);
    await audit(ctx.db.primary("core"), me.id, `report.${action}`, c.req.param("id"), null);
    return c.body(null, 204);
  })
  // Current price bounds for the drama rules editor; saved like any config key ("drama.pricing_bounds").
  .get("/series/rules", async (c) => {
    adminOf(c, "moderator");
    return c.json((await drama.priceBounds(c.get("ctx"))) satisfies DramaPriceBounds);
  })
  // Drama list for takedowns; removal and restore go through /content/series/:id like any moderated item.
  .get("/series", async (c) => {
    adminOf(c, "moderator");
    const { status, cursor } = query(c, AdminSeriesQuery);
    return c.json((await drama.adminList(c.get("ctx"), status, cursor, limitOf(c, 50, 100))) satisfies Page<AdminSeriesView>);
  })
  .post("/content/:kind/:id", async (c) => {
    const me = adminOf(c, "moderator");
    const kind = v.safeParse(ModeratedKind, c.req.param("kind"));
    if (!kind.success) throw new AppError("not_found");
    const { action } = await body(c, ContentAction);
    const ctx = c.get("ctx");
    await moderation.setRemoved(ctx, kind.output, c.req.param("id"), action === "remove");
    await audit(ctx.db.primary("core"), me.id, `${kind.output}.${action}`, c.req.param("id"), null);
    return c.body(null, 204);
  });
