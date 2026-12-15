import type { ChatHistory, ConversationSummary, PreviouslyView } from "@app/contracts";
import { ErrorCode } from "@app/contracts/realtime";
import { AppError, dmConversationId } from "@app/core";
import { many, one, placeholders } from "@app/db";
import { CONFIG_DEFAULTS } from "@app/domain/config";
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
  const id = await dmConversationId(meId, otherId);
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

/**
 * The "previously on" card of the viewer's chat with a Character: the newest night's recap and the dream it had since
 * they last wrote, shown once they have been away `previouslyAfterHours`. Nothing for any other chat.
 */
export async function previously(c: Context<AppEnv>, accountId: string, conversationId: string): Promise<PreviouslyView> {
  const ctx = c.get("ctx");
  const db = ctx.db.get("core");
  const none: PreviouslyView = { show: false, awayHours: 0, recap: [], dream: null };
  const rel = await one<{ character_id: string; dream: string | null; night_at: number | null; last_user_message_at: number | null }>(
    db,
    "SELECT character_id, dream, night_at, last_user_message_at FROM relationships WHERE user_id = ? AND conversation_id = ?",
    accountId,
    conversationId,
  );
  if (!rel?.last_user_message_at) return none;
  const episode = await one<{ bullets: string }>(db, "SELECT bullets FROM episodes WHERE user_id = ? AND character_id = ? ORDER BY day DESC LIMIT 1", accountId, rel.character_id);
  const memory = { ...CONFIG_DEFAULTS["memory.settings"], ...(await ctx.config.get<Partial<(typeof CONFIG_DEFAULTS)["memory.settings"]>>("memory.settings", {})) };
  const awayHours = Math.floor((ctx.now - rel.last_user_message_at) / 3_600_000);
  const recap = episode ? (JSON.parse(episode.bullets) as string[]) : [];
  const dream = rel.dream && (rel.night_at ?? 0) > rel.last_user_message_at ? rel.dream : null;
  return { show: awayHours >= memory.previouslyAfterHours && (recap.length > 0 || !!dream), awayHours, recap, dream };
}
