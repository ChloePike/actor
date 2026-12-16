import { AddCharacterAsset, CharacterChatMessage, type CharacterChatSent, CharacterUpload, CreateCharacter, QUEUE_TABS, SetCharacterStatus, UpdateCharacter, UpdateQueuedPost } from "@app/contracts";
import { AppError } from "@app/core";
import { MediaKind } from "@app/contracts/realtime";
import * as characters from "@app/domain/characters";
import * as chat from "@app/domain/chat";
import * as media from "@app/domain/media";
import * as posts from "@app/domain/posts";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { chatHistory, conversationList, sendRefused } from "../lib/dm.ts";
import { limit, viewerOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

const QueueQuery = v.object({ tab: v.optional(v.picklist(QUEUE_TABS), "pending"), character: v.optional(v.string()), cursor: v.optional(v.string()) });

/** The Characters a queue call covers: one the actor manages, or all of them */
async function scope(ctx: Parameters<typeof characters.managedIds>[0], actorId: string, characterId: string | undefined): Promise<string[]> {
  const ids = await characters.managedIds(ctx, actorId);
  if (!characterId) return ids;
  if (!ids.includes(characterId)) throw new AppError("forbidden");
  return [characterId];
}

export const characterRoutes = router()
  .post("/", async (c) => {
    const me = viewerOf(c);
    const id = await characters.create(c.get("ctx"), me, await body(c, CreateCharacter));
    return c.json({ id }, 201);
  })
  // Personas offered as templates in the creation wizard (the built-in ones live in the client)
  .get("/templates", async (c) => {
    viewerOf(c);
    return c.json({ items: await characters.templates(c.get("ctx")) });
  })
  .get("/queue", async (c) => {
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const q = query(c, QueueQuery);
    return c.json(await posts.queue(ctx, await scope(ctx, me.id, q.character), q.tab, q.cursor, limitOf(c)));
  })
  .post("/queue/approve-all", async (c) => {
    const me = viewerOf(c);
    const ctx = c.get("ctx");
    const input = await body(c, v.object({ characterId: v.optional(v.string()) }));
    return c.json({ approved: await posts.approveAll(ctx, await scope(ctx, me.id, input.characterId)) });
  })
  .get("/queue/:postId", async (c) => c.json(await posts.queueItem(c.get("ctx"), viewerOf(c).id, c.req.param("postId"))))
  .patch("/queue/:postId", async (c) => {
    const input = await body(c, UpdateQueuedPost);
    await posts.updateQueued(c.get("ctx"), viewerOf(c).id, c.req.param("postId"), {
      text: input.text,
      nsfw: input.nsfw,
      publishAt: input.publishAt === undefined ? undefined : input.publishAt === null ? null : Date.parse(input.publishAt),
      pictureKey: input.pictureKey,
    });
    return c.body(null, 204);
  })
  // A new picture for a queued post, generated from its text; the owner pays like for any picture of the Character
  .post("/queue/:postId/picture", async (c) => {
    const me = viewerOf(c);
    await limit(c, c.env.RL_WRITE);
    await characters.repicture(c.get("ctx"), me.id, c.req.param("postId"));
    return c.body(null, 202);
  })
  .post("/queue/:postId/:action{approve|publish}", async (c) => {
    const status = await posts.release(c.get("ctx"), viewerOf(c).id, c.req.param("postId"), c.req.param("action") === "publish");
    return c.json({ status });
  })
  .delete("/queue/:postId", async (c) => {
    await posts.remove(c.get("ctx"), viewerOf(c).id, c.req.param("postId"));
    return c.body(null, 204);
  })
  .get("/:id/pictures", async (c) => c.json(await characters.pictures(c.get("ctx"), viewerOf(c).id, c.req.param("id"), c.req.query("cursor"), limitOf(c, 30, 60))))
  // Owner takeover: the Character's chats, read and written as the Character. Sending goes through the Conversation
  // object like any message, so it is stored, delivered and keeps the Character's AI quiet there.
  .get("/:id/conversations", async (c) => {
    const id = c.req.param("id");
    await characters.assertCanChatAs(c.get("ctx"), viewerOf(c).id, id);
    const before = c.req.query("before");
    return c.json({ items: await conversationList(c, id, null, before ? Number(before) : null, limitOf(c, 30, 100)) });
  })
  .get("/:id/conversations/:conversationId/messages", async (c) => {
    const id = c.req.param("id");
    await characters.assertCanChatAs(c.get("ctx"), viewerOf(c).id, id);
    const before = c.req.query("before");
    return c.json(await chatHistory(c, id, c.req.param("conversationId"), before ? Number(before) : null, limitOf(c, 40, 100)));
  })
  .post("/:id/conversations/:conversationId/messages", async (c) => {
    const id = c.req.param("id");
    await characters.assertCanChatAs(c.get("ctx"), viewerOf(c).id, id);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CharacterChatMessage);
    const r = await c.env.CONVERSATION.getByName(c.req.param("conversationId")).send(id, {
      clientId: input.clientId,
      text: input.text,
      media: input.media.map((m) => ({ key: m.key, kind: MediaKind.IMAGE, width: m.width, height: m.height, durationMs: 0, nsfw: false, placeholder: "" })),
      maxPricePoints: 0,
      replyToId: "",
    });
    if ("error" in r) throw sendRefused(r);
    return c.json({ messageId: r.messageId, seq: r.seq, createdAt: r.createdAt } satisfies CharacterChatSent, 201);
  })
  // Chat images (and library videos) are owned by the Character, so a message claims them as its sender like any chat image.
  .post("/:id/uploads", async (c) => {
    const id = c.req.param("id");
    const ctx = c.get("ctx");
    await characters.assertCanChatAs(ctx, viewerOf(c).id, id);
    await limit(c, c.env.RL_WRITE);
    const input = await body(c, CharacterUpload);
    return c.json(await media.requestUpload(ctx, id, input.kind, input.contentType, input.bytes));
  })
  // The Character's asset library: photos and videos its chats send on request instead of generating new ones
  .get("/:id/assets", async (c) => c.json(await chat.assets(c.get("ctx"), viewerOf(c).id, c.req.param("id"), c.req.query("cursor"), limitOf(c, 30, 60))))
  .post("/:id/assets", async (c) => {
    const input = await body(c, AddCharacterAsset);
    return c.json(await chat.addAsset(c.get("ctx"), viewerOf(c).id, c.req.param("id"), { ...input, durationMs: input.durationMs ?? 0 }), 201);
  })
  .delete("/:id/assets/:assetId", async (c) => {
    await chat.removeAsset(c.get("ctx"), viewerOf(c).id, c.req.param("id"), c.req.param("assetId"));
    return c.body(null, 204);
  })
  .post("/:id/status", async (c) => {
    const { status } = await body(c, SetCharacterStatus);
    await characters.setStatus(c.get("ctx"), viewerOf(c).id, c.req.param("id"), status);
    return c.body(null, 204);
  })
  .delete("/:id", async (c) => {
    await characters.remove(c.get("ctx"), viewerOf(c).id, c.req.param("id"));
    return c.body(null, 204);
  })
  .get("/:id", async (c) => c.json(await characters.settings(c.get("ctx"), viewerOf(c).id, c.req.param("id"))))
  .patch("/:id", async (c) => {
    await characters.update(c.get("ctx"), viewerOf(c).id, c.req.param("id"), await body(c, UpdateCharacter));
    return c.body(null, 204);
  });
