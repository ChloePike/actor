/**
 * Realtime entry: validate the ticket, then hand the WebSocket upgrade to the account's UserHub.
 * Validation happens here so invalid requests never wake (or bill) a Durable Object.
 */
import type { RealtimeEnv } from "./env.ts";
import { own } from "./exports.ts";
import { REALTIME_SUBPROTOCOL } from "@app/contracts/realtime";
import { createLogger, verifyToken } from "@app/core";

export { UserHub } from "./user-hub.ts";
export { Conversation } from "./conversation.ts";
export { CounterShard } from "./counter-shard.ts";

const log = createLogger({ worker: "realtime" });

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/rt/connect") return new Response("Not found", { status: 404 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const protocols = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((s) => s.trim());
    if (!protocols.includes(REALTIME_SUBPROTOCOL)) return new Response("Unsupported protocol", { status: 400 });
    // Browsers cannot set headers on WebSocket, so the short-lived ticket travels in the query string
    const ticket = url.searchParams.get("t") ?? "";
    const claims = await verifyToken(ticket, env.TOKEN_SECRET, "rt");
    if (!claims) {
      log.info("rt.reject", { reason: "ticket" });
      return new Response("Unauthorized", { status: 401 });
    }
    const headers = new Headers(request.headers);
    headers.set("x-account-id", claims.sub);
    headers.set("x-session-id", claims.sid);
    void ctx;
    return own(ctx).UserHub.getByName(claims.sub).fetch(new Request(request.url, { headers }));
  },
} satisfies ExportedHandler<RealtimeEnv>;
