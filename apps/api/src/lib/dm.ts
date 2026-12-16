import type { ChatHistory, ChatSearchHit, ConversationFilter, ConversationInfo, ConversationSummary, PreviouslyView } from "@app/contracts";
import { ErrorCode, MediaKind } from "@app/contracts/realtime";
import { AppError, dmConversationId, type ErrorCode as ApiErrorCode } from "@app/core";
import { one } from "@app/db";
import { CONFIG_DEFAULTS } from "@app/domain/config";
import * as accounts from "@app/domain/accounts";
import * as chat from "@app/domain/chat";
import * as links from "@app/domain/links";
import * as posts from "@app/domain/posts";
import * as stories from "@app/domain/stories";
import type { Context } from "hono";
import type { AppEnv } from "./app.ts";

/** Chats searched at once by GET /chat/search: the newest ones, each searched in its own Durable Object */
const SEARCH_FAN_OUT = 30;

/**
 * Open (or reopen) the DM between two accounts. Its conversation ID is derived from the two account IDs, so opening
 * it twice returns the same object. Refused when the other account is inactive, blocked the actor, or does not take
 * messages from it (who can message me); someone it does not follow reaches it as a message request.
 */
export async function openDm(c: Context<AppEnv>, meId: string, otherId: string): Promise<string> {
  if (otherId === meId) throw new AppError("bad_request");
  const ctx = c.get("ctx");
  const me = await accounts.byId(ctx, meId);
  if (!me || me.status !== "active") throw new AppError("not_found");
  const id = await dmConversationId(meId, otherId);
  // An existing chat stays open whatever the setting says now; only a new one is checked.
  const existing = await c.env.USER_HUB.getByName(meId).conversation(id);
  const [other] = existing ? await existingPeer(c, otherId) : await chat.admit(ctx, meId, [otherId]);
  if (!other) throw new AppError("not_found");
  await c.env.CONVERSATION.getByName(id).init(id, [
    { accountId: meId, kind: me.kind },
    { accountId: other.id, kind: other.kind, request: other.request },
  ]);
  return id;
}

async function existingPeer(c: Context<AppEnv>, otherId: string): Promise<chat.Admitted[]> {
  const other = await accounts.byId(c.get("ctx"), otherId);
  return other && other.status === "active" ? [{ id: other.id, kind: other.kind, request: false }] : [];
}

/** The API error for a refused `Conversation.send`: the price or the daily cap travel in the details. */
export function sendRefused(r: { error: ErrorCode; message: string }): AppError {
  const n = Number(r.message.split(":")[1] ?? 0);
  if (r.error === ErrorCode.PAYMENT_REQUIRED) return new AppError("payment_required", undefined, r.message.startsWith("price:") ? { price: n } : undefined);
  if (r.error === ErrorCode.CHAT_LIMIT) return new AppError("chat_limit", undefined, { limit: n });
  if (r.error === ErrorCode.RATE_LIMITED) return new AppError("rate_limited");
  return new AppError(r.error === ErrorCode.FORBIDDEN ? "forbidden" : "bad_request");
}

/** A Conversation group operation's refusal, as an API error */
export function refused(code: ApiErrorCode | null): void {
  if (code) throw new AppError(code);
}

/** An inbox row as the UserHub keeps it */
interface HubEntry {
  conversationId: string;
  kind: "dm" | "group";
  lastSeq: number;
  lastReadSeq: number;
  preview: string;
  peerId: string;
  title: string;
  avatar: string;
  lastSenderId: string;
  updatedAt: number;
  muted: boolean;
  pinned: boolean;
  request: boolean;
  peerReadSeq: number;
}

/** `accountId`: whose inbox this is (the viewer, or a Character its owner reads as) */
async function summarize(c: Context<AppEnv>, accountId: string, list: HubEntry[]): Promise<ConversationSummary[]> {
  const ctx = c.get("ctx");
  const people = await accounts.summaries(ctx, list.flatMap((l) => [l.peerId, l.kind === "group" ? l.lastSenderId : ""]).filter(Boolean));
  return list.map((l) => ({
    conversationId: l.conversationId,
    kind: l.kind,
    lastSeq: l.lastSeq,
    lastReadSeq: l.lastReadSeq,
    preview: l.preview,
    updatedAt: l.updatedAt,
    peer: people.get(l.peerId) ?? null,
    title: l.title,
    avatar: l.avatar ? ctx.media.publicUrl(l.avatar) : null,
    lastSender: l.kind === "group" ? (people.get(l.lastSenderId) ?? null) : null,
    unread: l.lastSeq > l.lastReadSeq,
    muted: l.muted,
    pinned: l.pinned,
    request: l.request,
    receipt: l.kind === "dm" && l.lastSenderId === accountId ? (l.peerReadSeq >= l.lastSeq ? "read" : "sent") : null,
  }));
}

/** An account's chats, newest first (pinned on top), read from its UserHub. A Character's are read by its owner (takeover). */
export async function conversationList(c: Context<AppEnv>, accountId: string, filter: ConversationFilter | null, before: number | null, limit: number): Promise<ConversationSummary[]> {
  return summarize(c, accountId, await c.env.USER_HUB.getByName(accountId).conversations(filter, before, limit));
}

/**
 * A page of one chat as member `accountId` sees it (empty for a non-member); the peer is the other member of the DM.
 * Shared posts come as cards the reader may see, videos with their HLS playlist and poster.
 */
export async function chatHistory(c: Context<AppEnv>, accountId: string, conversationId: string, before: number | null, limit: number): Promise<ChatHistory> {
  const page = await c.env.CONVERSATION.getByName(conversationId).page(accountId, before, limit);
  const memberIds = Object.keys(page.readUpTo);
  const peerId = memberIds.length === 2 ? memberIds.find((id) => id !== accountId) : undefined;
  const ctx = c.get("ctx");
  const postIds = [...new Set(page.messages.map((m) => m.postId).filter((id): id is string => !!id))];
  const videoKeys = page.messages.flatMap((m) => m.media.filter((x) => x.kind === MediaKind.VIDEO).map((x) => x.key));
  const contactIds = page.messages.map((m) => m.contactId).filter((id): id is string => !!id);
  const soundIds = page.messages.map((m) => m.soundId).filter((id): id is string => !!id);
  const [people, cards, videos, receiptsOff, sounds] = await Promise.all([
    accounts.summaries(ctx, [...new Set([...(peerId ? [peerId] : []), ...contactIds])]),
    posts.hydrate(ctx, postIds, { direct: true }),
    chat.videoUrls(ctx, videoKeys),
    chat.receiptsOff(ctx, memberIds),
    stories.soundCards(ctx, soundIds),
  ]);
  const peer = peerId ? (people.get(peerId) ?? null) : null;
  const linksOf = await links.lookup(ctx, page.messages.map((m) => ({ text: m.text, by: m.senderId })));
  const byPost = new Map(cards.map((p) => [p.id, p]));
  const messages = page.messages.map(({ postId, contactId, soundId, ...m }) => ({
    ...m,
    post: postId ? { id: postId, view: byPost.get(postId) ?? null } : null,
    contact: contactId ? { id: contactId, account: people.get(contactId) ?? null } : null,
    sound: soundId ? { id: soundId, view: sounds.get(soundId) ?? null } : null,
    media: m.media.map((x) => {
      const v = x.kind === MediaKind.VIDEO ? videos.get(x.key) : undefined;
      return { ...x, url: v?.url ?? ctx.media.publicUrl(x.key), posterUrl: v?.posterUrl ?? null };
    }),
  }));
  return { messages, readUpTo: chat.visibleReads(page.readUpTo, accountId, receiptsOff), peer, ...links.withLinks(Object.assign({}, ...page.messages.map((m) => linksOf(m.text)))) };
}

/** The chat itself as the member sees it: members, settings, and for a DM the price of the next message and presence. */
export async function conversationInfo(c: Context<AppEnv>, accountId: string, conversationId: string): Promise<ConversationInfo> {
  const ctx = c.get("ctx");
  const convo = c.env.CONVERSATION.getByName(conversationId);
  const [state, entry] = await Promise.all([convo.info(accountId), c.env.USER_HUB.getByName(accountId).conversation(conversationId)]);
  if (!state) throw new AppError("not_found");
  const people = await accounts.summaries(ctx, state.members.map((m) => m.accountId));
  const peerId = state.kind === "dm" ? state.members.find((m) => m.accountId !== accountId)?.accountId : undefined;
  const [price, presence] = peerId ? await Promise.all([convo.quote(accountId), peerPresence(c, peerId)]) : [null, null];
  return {
    id: conversationId,
    kind: state.kind,
    name: state.name,
    avatar: state.avatarKey ? ctx.media.publicUrl(state.avatarKey) : null,
    announcement: state.announcement,
    charactersSpeak: state.charactersSpeak,
    members: state.members.flatMap((m) => {
      const account = people.get(m.accountId);
      return account ? [{ account, role: m.role }] : [];
    }),
    myRole: state.myRole,
    muted: entry?.muted ?? false,
    pinned: entry?.pinned ?? false,
    request: state.request,
    peer: peerId ? (people.get(peerId) ?? null) : null,
    price,
    presence,
    unsendWindowMs: (await ctx.config.get("chat.unsend_minutes", 1440)) * 60_000,
    removed: state.removed,
  };
}

/** A person's presence as others see it; Characters have no sockets of their own and show none. */
export async function peerPresence(c: Context<AppEnv>, peerId: string) {
  const [peer] = (await accounts.summaries(c.get("ctx"), [peerId])).values();
  if (!peer || peer.kind === "character") return null;
  return c.env.USER_HUB.getByName(peerId).presence();
}

/** Messages containing `q` across the account's newest chats, newest chat first, a few per chat. */
export async function searchAll(c: Context<AppEnv>, accountId: string, q: string): Promise<ChatSearchHit[]> {
  const recent = await c.env.USER_HUB.getByName(accountId).recentConversations(SEARCH_FAN_OUT);
  const found = await Promise.all(recent.map((r) => c.env.CONVERSATION.getByName(r.conversationId).search(accountId, q, 3)));
  const hits = recent.map((r, i) => ({ entry: r, messages: found[i]! })).filter((h) => h.messages.length);
  const summaries = await summarize(c, accountId, hits.map((h) => h.entry));
  return hits.map((h, i) => ({ conversation: summaries[i]!, messages: h.messages }));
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
