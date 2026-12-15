import * as v from "valibot";
import { router } from "../lib/app.ts";
import { chatHistory, conversationList, openDm, previously } from "../lib/dm.ts";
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
    return c.json({ items: await conversationList(c, me.id, before ? Number(before) : null, limitOf(c, 30, 100)) });
  })
  .get("/conversations/:id/messages", async (c) => {
    const me = viewerOf(c);
    const before = c.req.query("before");
    return c.json(await chatHistory(c, me.id, c.req.param("id"), before ? Number(before) : null, limitOf(c, 40, 100)));
  })
  .get("/conversations/:id/previously", async (c) => c.json(await previously(c, viewerOf(c).id, c.req.param("id"))))
  .get("/pricing/:accountId", async (c) => {
    const r = await c.get("ctx").db.get("core").prepare("SELECT start_price, per_message, exempt_followed FROM message_pricing WHERE account_id = ?").bind(c.req.param("accountId")).first();
    return c.json(r ?? { start_price: 0, per_message: 0, exempt_followed: 1 });
  });
