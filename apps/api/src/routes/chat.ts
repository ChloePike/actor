import { AddGroupMembers, AssetRequest, ChatToggle, CONVERSATION_FILTERS, CreateGroup, ForwardMessage, SetGroupRole, UpdateGroup, type AssetRequestResult, type ConversationFilter, type ConversationList, type ForwardResult, type MessagePricing } from "@app/contracts";
import { MediaKind } from "@app/contracts/realtime";
import { AppError, newId } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as chat from "@app/domain/chat";
import * as commerce from "@app/domain/commerce";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { chatHistory, conversationInfo, conversationList, openDm, peerPresence, previously, refused, searchAll, sendRefused } from "../lib/dm.ts";
import { limit, viewerOf } from "../lib/guards.ts";
import { body, limitOf } from "../lib/validate.ts";

const filterOf = (q: string | undefined): ConversationFilter | null => ((CONVERSATION_FILTERS as readonly string[]).includes(q ?? "") ? (q as ConversationFilter) : null);
const query = (q: string | undefined) => (q ?? "").trim().slice(0, 100);

/**
 * Chat over HTTP is for setup, history and management. Sending, receipts and typing go through the WebSocket
 * (Story replies and Character asset requests are the exceptions).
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
    const filter = filterOf(c.req.query("filter"));
    const [items, requests] = await Promise.all([
      conversationList(c, me.id, filter, before ? Number(before) : null, limitOf(c, 30, 100)),
      before ? 0 : c.env.USER_HUB.getByName(me.id).requestCount(),
    ]);
    return c.json({ items, requests } satisfies ConversationList);
  })
  .get("/search", async (c) => {
    const q = query(c.req.query("q"));
    return c.json({ items: q ? await searchAll(c, viewerOf(c).id, q) : [] });
  })
  .get("/conversations/:id", async (c) => c.json(await conversationInfo(c, viewerOf(c).id, c.req.param("id"))))
  .get("/conversations/:id/messages", async (c) => {
    const me = viewerOf(c);
    const before = c.req.query("before");
    return c.json(await chatHistory(c, me.id, c.req.param("id"), before ? Number(before) : null, limitOf(c, 40, 100)));
  })
  .get("/conversations/:id/previously", async (c) => c.json(await previously(c, viewerOf(c).id, c.req.param("id"))))
  .get("/conversations/:id/search", async (c) => {
    const q = query(c.req.query("q"));
    return c.json({ items: q ? await c.env.CONVERSATION.getByName(c.req.param("id")).search(viewerOf(c).id, q, 30) : [] });
  })
  // Polled by an open DM; Characters have no presence of their own.
  .get("/conversations/:id/presence", async (c) => {
    const me = viewerOf(c);
    const state = await c.env.CONVERSATION.getByName(c.req.param("id")).info(me.id);
    const peerId = state?.kind === "dm" ? state.members.find((m) => m.accountId !== me.id)?.accountId : undefined;
    return c.json(peerId ? await peerPresence(c, peerId) : null);
  })
  .post("/conversations/:id/accept", async (c) => {
    if (!(await c.env.CONVERSATION.getByName(c.req.param("id")).accept(viewerOf(c).id))) throw new AppError("not_found");
    return c.body(null, 204);
  })
  // Delete the chat for me (also declines a message request): the history so far goes, the chat leaves the inbox.
  .delete("/conversations/:id", async (c) => {
    if (!(await c.env.CONVERSATION.getByName(c.req.param("id")).clear(viewerOf(c).id))) throw new AppError("not_found");
    return c.body(null, 204);
  })
  .put("/conversations/:id/pin", async (c) => {
    const { on } = await body(c, ChatToggle);
    const ctx = c.get("ctx");
    const ok = await c.env.USER_HUB.getByName(viewerOf(c).id).setPinned(c.req.param("id"), on, await ctx.config.get("chat.max_pins", 5), ctx.now);
    if (!ok) throw new AppError("conflict", "too many pinned");
    return c.body(null, 204);
  })
  .put("/conversations/:id/mute", async (c) => {
    const { on } = await body(c, ChatToggle);
    await c.env.USER_HUB.getByName(viewerOf(c).id).setMuted(c.req.param("id"), on);
    return c.body(null, 204);
  })
  // ?for=all unsends (the sender, within chat.unsend_minutes); otherwise the message is deleted for the viewer only.
  .delete("/conversations/:id/messages/:messageId", async (c) => {
    const me = viewerOf(c);
    const convo = c.env.CONVERSATION.getByName(c.req.param("id"));
    if (c.req.query("for") === "all") {
      const minutes = await c.get("ctx").config.get("chat.unsend_minutes", 1440);
      refused(await convo.unsend(me.id, c.req.param("messageId"), minutes * 60_000));
    } else if (!(await convo.hide(me.id, c.req.param("messageId")))) throw new AppError("not_found");
    return c.body(null, 204);
  })
  /**
   * Forward a message into other chats of the viewer's. Only what is safe to show elsewhere goes (chat.assertForwardableMedia);
   * the media objects are shared with the original, so a takedown or an unsend of the original removes them from the
   * forwards too. Each target applies its own rules: a DM with a block either way is refused, a paid DM charges up to
   * maxPricePoints. Who-can-message-me does not apply: like typing, a forward only goes into chats that already exist.
   */
  .post("/conversations/:id/messages/:messageId/forward", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, ForwardMessage);
    const ctx = c.get("ctx");
    const sourceId = c.req.param("id");
    const messageId = c.req.param("messageId");
    const content = await c.env.CONVERSATION.getByName(sourceId).forwardable(me.id, messageId);
    if (typeof content === "string") throw new AppError(content);
    await chat.assertForwardableMedia(ctx, content.media.map((m) => m.key));
    const items = await Promise.all(
      [...new Set(input.to)].map(async (conversationId): Promise<ForwardResult["items"][number]> => {
        const refuse = (error: string) => ({ conversationId, messageId: null, charged: 0, error });
        const convo = c.env.CONVERSATION.getByName(conversationId);
        const state = await convo.info(me.id);
        if (!state) return refuse("not_found");
        if (state.removed) return refuse("group_removed");
        const peerId = state.kind === "dm" ? state.members.find((m) => m.accountId !== me.id)?.accountId : undefined;
        if (peerId && (await chat.blockedBetween(ctx, me.id, peerId))) return refuse("forbidden");
        const r = await convo.forward(me.id, `${sourceId}:${messageId}`, content, input.maxPricePoints);
        if ("error" in r) return refuse(sendRefused(r).code);
        return { conversationId, messageId: r.messageId, charged: r.charged, error: null };
      }),
    );
    return c.json({ items } satisfies ForwardResult);
  })
  .get("/asset-prices", async (c) => c.json(await chat.assetPrices(c.get("ctx"))))
  /**
   * A Character in the chat sends a photo or video from its asset library (spec: Asset reuse for Character images),
   * charged like a paid message to the Character. When nothing fits, a new photo or video can be generated (202,
   * `generating`; charged once it is sent); otherwise asset_none and nothing is charged.
   */
  .post("/conversations/:id/asset-requests", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, AssetRequest);
    const ctx = c.get("ctx");
    const conversationId = c.req.param("id");
    const convo = c.env.CONVERSATION.getByName(conversationId);
    const state = await convo.info(me.id);
    if (!state || !state.members.some((m) => m.accountId === input.characterId && m.kind === "character")) throw new AppError("not_found");
    const price = (await chat.assetPrices(ctx))[input.kind];
    if (price > input.maxPricePoints) throw new AppError("payment_required", undefined, { price });
    const asset = await chat.pickAsset(ctx, input.characterId, me.id, input.kind, input.hint);
    if (!asset) {
      const pending = await chat.startAssetGeneration(ctx, { userId: me.id, characterId: input.characterId, conversationId, kind: input.kind, hint: input.hint, price });
      if (pending) return c.json({ messageId: null, charged: 0, generating: true } satisfies AssetRequestResult, 202);
    }
    if (!asset || !(await chat.recordAssetSend(ctx, me.id, asset.id))) throw new AppError("asset_none");
    // With chat.asset_reuse_paid off, photos and videos from the library are free; generated ones are charged on send
    const charged = (await ctx.config.get<boolean>("chat.asset_reuse_paid", true)) ? price : 0;
    try {
      if (charged > 0) {
        await commerce.transfer(ctx, {
          payerId: me.id,
          payeeId: input.characterId,
          points: charged,
          paidReason: "message_sent",
          earnedReason: "message_received",
          ref: { type: "asset", id: `${conversationId}:${asset.id}` },
          idemKey: `asset:${conversationId}:${me.id}:${asset.id}`,
        });
      }
    } catch (e) {
      await chat.forgetAssetSend(ctx, me.id, asset.id);
      throw e;
    }
    const kind = asset.kind === "video" ? MediaKind.VIDEO : MediaKind.IMAGE;
    const r = await convo.postAsCharacter(input.characterId, "", [{ key: asset.key, kind, width: asset.width, height: asset.height, durationMs: asset.durationMs, nsfw: false, placeholder: "" }], { asset: true });
    if ("error" in r) throw sendRefused(r);
    return c.json({ messageId: r.messageId, charged } satisfies AssetRequestResult, 201);
  })
  .post("/groups", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CreateGroup);
    const ctx = c.get("ctx");
    // People create groups; a Character joins one when added.
    if ((await accounts.byId(ctx, me.id))?.kind !== "human") throw new AppError("forbidden");
    const [maxMembers, maxCharacters, admitted] = await Promise.all([
      ctx.config.get("chat.group_max_members", 50),
      ctx.config.get("chat.group_max_characters", 5),
      chat.admit(ctx, me.id, input.memberIds),
    ]);
    if (!admitted.length) throw new AppError("bad_request");
    if (admitted.length + 1 > maxMembers || admitted.filter((a) => a.kind === "character").length > maxCharacters) throw new AppError("group_full");
    const id = `grp-${newId(ctx.now)}`;
    await c.env.CONVERSATION.getByName(id).createGroup(id, me.id, input.name, admitted);
    return c.json({ id }, 201);
  })
  .patch("/groups/:id", async (c) => {
    const me = viewerOf(c);
    const patch = await body(c, UpdateGroup);
    // Group avatars are the actor's own image uploads (keys are namespaced per uploader), like profile avatars.
    if (patch.avatarKey && !patch.avatarKey.startsWith(`u/${me.id}/`)) throw new AppError("forbidden");
    refused(await c.env.CONVERSATION.getByName(c.req.param("id")).updateGroup(me.id, patch));
    return c.body(null, 204);
  })
  .post("/groups/:id/members", async (c) => {
    const me = viewerOf(c);
    const input = await body(c, AddGroupMembers);
    const ctx = c.get("ctx");
    const [maxMembers, maxCharacters, admitted] = await Promise.all([
      ctx.config.get("chat.group_max_members", 50),
      ctx.config.get("chat.group_max_characters", 5),
      chat.admit(ctx, me.id, input.accountIds),
    ]);
    refused(await c.env.CONVERSATION.getByName(c.req.param("id")).addMembers(me.id, admitted, { maxMembers, maxCharacters }));
    return c.body(null, 204);
  })
  // Removing oneself is leaving.
  .delete("/groups/:id/members/:accountId", async (c) => {
    refused(await c.env.CONVERSATION.getByName(c.req.param("id")).removeMember(viewerOf(c).id, c.req.param("accountId")));
    return c.body(null, 204);
  })
  .put("/groups/:id/members/:accountId/role", async (c) => {
    const { role } = await body(c, SetGroupRole);
    refused(await c.env.CONVERSATION.getByName(c.req.param("id")).setRole(viewerOf(c).id, c.req.param("accountId"), role));
    return c.body(null, 204);
  })
  .get("/pricing/:accountId", async (c) => {
    const r = await c.get("ctx").db.get("core").prepare("SELECT start_price, per_message, exempt_followed FROM message_pricing WHERE account_id = ?").bind(c.req.param("accountId")).first<{ start_price: number; per_message: number; exempt_followed: number }>();
    const exemptDefault = r ? true : await c.get("ctx").config.get<boolean>("chat.exempt_followed_default", true);
    return c.json((r ? { startPrice: r.start_price, perMessage: r.per_message, exemptFollowed: !!r.exempt_followed } : { startPrice: 0, perMessage: 0, exemptFollowed: exemptDefault }) satisfies MessagePricing);
  });
