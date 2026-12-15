import type { ChatHistory, ConversationSummary } from "@app/contracts";
import * as accounts from "@app/domain/accounts";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { openDm } from "../lib/dm.ts";
import { viewerOf } from "../lib/guards.ts";
import { body, limitOf } from "../lib/validate.ts";

/**
 * Chat over HTTP is only for setup and history. Sending, receipts and typing go through the WebSocket
 * (Story replies are the exception: POST /stories/:id/reply).
 */
export const chatRoutes = router()
  .post("/conversations", async (c) => {
    const me = viewerOf(c);
    const { with: other } = await body(c, v.object({ with: v.string() }));
    return c.json({ id: await openDm(c, me.id, other) });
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
    const peerId = Object.keys(page.readUpTo).find((id) => id !== me.id);
    const peer = peerId ? ((await accounts.summaries(c.get("ctx"), [peerId])).get(peerId) ?? null) : null;
    return c.json({ ...page, peer } satisfies ChatHistory);
  })
  .get("/pricing/:accountId", async (c) => {
    const r = await c.get("ctx").db.get("core").prepare("SELECT start_price, per_message, exempt_followed FROM message_pricing WHERE account_id = ?").bind(c.req.param("accountId")).first();
    return c.json(r ?? { start_price: 0, per_message: 0, exempt_followed: 1 });
  });
