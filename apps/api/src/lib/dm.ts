import type { ChatHistory, ConversationSummary } from "@app/contracts";
import { ErrorCode } from "@app/contracts/realtime";
import { AppError, sha256Hex } from "@app/core";
import { many, placeholders } from "@app/db";
import * as accounts from "@app/domain/accounts";
import type { Context } from "hono";
import type { AppEnv } from "./app.ts";

/**
 * Open (or reopen) the DM between two accounts. Its conversation ID is derived from the two account IDs, so opening
 * it twice returns the same object. Refused when either account is inactive or the other one blocked the actor.
 */
export async function openDm(c: Context<AppEnv>, meId: string, otherId: string): Promise<string> {
  if (otherId === meId) throw new AppError("bad_request");
  const ctx = c.get("ctx");
  const rows = await many<{ id: string; kind: "human" | "character" }>(ctx.db.get("core"), `SELECT id, kind FROM accounts WHERE id IN (${placeholders(2)}) AND status = 'active'`, meId, otherId);
  if (rows.length !== 2) throw new AppError("not_found");
  const blocked = await ctx.db.get("core").prepare("SELECT 1 FROM blocks WHERE account_id = ? AND target_id = ? AND kind = 'block'").bind(otherId, meId).first();
  if (blocked) throw new AppError("forbidden");
  const id = "dm-" + (await sha256Hex([meId, otherId].sort().join(":"))).slice(0, 32);
  await c.env.CONVERSATION.getByName(id).init(id, rows.map((r) => ({ accountId: r.id, kind: r.kind })));
  return id;
}

/** The API error for a refused `Conversation.send`: the price or the daily cap travel in the details. */
export function sendRefused(r: { error: ErrorCode; message: string }): AppError {
  const n = Number(r.message.split(":")[1] ?? 0);
  if (r.error === ErrorCode.PAYMENT_REQUIRED) return new AppError("payment_required", undefined, r.message.startsWith("price:") ? { price: n } : undefined);
  if (r.error === ErrorCode.CHAT_LIMIT) return new AppError("chat_limit", undefined, { limit: n });
  return new AppError(r.error === ErrorCode.FORBIDDEN ? "forbidden" : "bad_request");
}

/** An account's chats, newest first, read from its UserHub. A Character's are read by its owner (takeover). */
export async function conversationList(c: Context<AppEnv>, accountId: string, before: number | null, limit: number): Promise<ConversationSummary[]> {
  const list = await c.env.USER_HUB.getByName(accountId).conversations(before, limit);
  const peers = await accounts.summaries(c.get("ctx"), list.map((l) => l.peerId).filter(Boolean));
  return list.map((l) => ({ conversationId: l.conversationId, lastSeq: l.lastSeq, lastReadSeq: l.lastReadSeq, preview: l.preview, updatedAt: l.updatedAt, peer: peers.get(l.peerId) ?? null, unread: l.lastSeq > l.lastReadSeq }));
}

/** A page of one chat as member `accountId` sees it (empty for a non-member); the peer is the other member of the DM. */
export async function chatHistory(c: Context<AppEnv>, accountId: string, conversationId: string, before: number | null, limit: number): Promise<ChatHistory> {
  const page = await c.env.CONVERSATION.getByName(conversationId).page(accountId, before, limit);
  const peerId = Object.keys(page.readUpTo).find((id) => id !== accountId);
  const ctx = c.get("ctx");
  const peer = peerId ? ((await accounts.summaries(ctx, [peerId])).get(peerId) ?? null) : null;
  const messages = page.messages.map((m) => ({ ...m, media: m.media.map((x) => ({ ...x, url: ctx.media.publicUrl(x.key) })) }));
  return { ...page, messages, peer };
}
