import type { ConversationSummary } from "@app/contracts";
import { AppError, sha256Hex } from "@app/core";
import * as accounts from "@app/domain/accounts";
import { many, placeholders } from "@app/db";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { viewerOf } from "../lib/guards.ts";
import { body, limitOf } from "../lib/validate.ts";

/**
 * Chat over HTTP is only for setup and history. Sending, receipts and typing go through the WebSocket.
 * A DM's conversation ID is derived from the two account IDs, so opening it twice returns the same object.
 */
export const chatRoutes = router()
  .post("/conversations", async (c) => {
    const me = viewerOf(c);
    const { with: other } = await body(c, v.object({ with: v.string() }));
    if (other === me.id) throw new AppError("bad_request");
    const ctx = c.get("ctx");
    const rows = await many<{ id: string; kind: "human" | "character" }>(ctx.db.get("core"), `SELECT id, kind FROM accounts WHERE id IN (${placeholders(2)}) AND status = 'active'`, me.id, other);
    if (rows.length !== 2) throw new AppError("not_found");
    const blocked = await ctx.db.get("core").prepare("SELECT 1 FROM blocks WHERE account_id = ? AND target_id = ? AND kind = 'block'").bind(other, me.id).first();
    if (blocked) throw new AppError("forbidden");
    const id = "dm-" + (await sha256Hex([me.id, other].sort().join(":"))).slice(0, 32);
    await c.env.CONVERSATION.getByName(id).init(rows.map((r) => ({ accountId: r.id, kind: r.kind })));
    return c.json({ id });
  })
  .get("/conversations", async (c) => {
    const me = viewerOf(c);
    const before = c.req.query("before");
    const list = await c.env.USER_HUB.getByName(me.id).conversations(before ? Number(before) : null, limitOf(c, 30, 100));
    const peers = await accounts.summaries(c.get("ctx"), list.map((l) => l.peerId).filter(Boolean));
    return c.json({ items: list.map((l): ConversationSummary => ({ conversationId: l.conversationId, lastSeq: l.lastSeq, lastReadSeq: l.lastReadSeq, preview: l.preview, updatedAt: l.updatedAt, peer: peers.get(l.peerId) ?? null, unread: l.lastSeq > l.lastReadSeq })) });
  })
  .get("/conversations/:id/messages", async (c) => {
    const me = viewerOf(c);
    const before = c.req.query("before");
    const page = await c.env.CONVERSATION.getByName(c.req.param("id")).page(me.id, before ? Number(before) : null, limitOf(c, 40, 100));
    return c.json(page);
  })
  .get("/pricing/:accountId", async (c) => {
    const r = await c.get("ctx").db.get("core").prepare("SELECT start_price, per_message, exempt_followed FROM message_pricing WHERE account_id = ?").bind(c.req.param("accountId")).first();
    return c.json(r ?? { start_price: 0, per_message: 0, exempt_followed: 1 });
  });
