import type { AccountSummary, ChatHistory, ChatMessageView, ChatReaction, ChatSystemEvent, ConversationSummary, PostView } from "@app/contracts";
import { CHAT_REACTIONS, messageReportId } from "@app/contracts";
import { MediaKind, type ChatMessage } from "@app/contracts/realtime";
import { useT } from "@app/i18n/react";
import { Avatar, Icon, MenuRow, MessageBubble, MessageMeta, MessageReactions, NameLine, ReactionPicker, Sheet, UnreadBadge, type MessageStatus } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { clockTime, relativeTime } from "../lib/format.ts";
import { useHls } from "../lib/hls.ts";
import { ListSkeleton } from "./States.tsx";
import { StoryQuote, type StoryRef } from "./StoryQuote.tsx";
import { ReportSheet } from "./Report.tsx";

export interface ChatMedia { url: string; width: number; height: number; kind: "image" | "video" | "audio"; durationMs?: number; posterUrl?: string | null }

export interface ChatMsg {
  key: string;
  id?: string;
  seq: number;
  senderId: string;
  text: string;
  createdAt: number;
  status?: MessageStatus;
  story?: StoryRef | null;
  media?: ChatMedia[];
  mediaRemoved?: boolean;
  post?: { id: string; view: PostView | null } | null;
  system?: ChatSystemEvent | null;
  unsent?: boolean;
  forwarded?: boolean;
  reactions?: ChatReaction[];
  charged?: number;
  /** A video still being transcoded before it is sent */
  processing?: boolean;
}

const KIND: Record<number, ChatMedia["kind"]> = { [MediaKind.IMAGE]: "image", [MediaKind.VIDEO]: "video", [MediaKind.AUDIO]: "audio" };

export function fromView(m: ChatMessageView): ChatMsg {
  return {
    key: m.id,
    id: m.id,
    seq: m.seq,
    senderId: m.senderId,
    text: m.text,
    createdAt: m.createdAt,
    story: m.story,
    media: m.media.map((x) => ({ url: x.url, width: x.width, height: x.height, kind: KIND[x.kind] ?? "image", durationMs: x.durationMs, posterUrl: x.posterUrl })),
    mediaRemoved: m.mediaRemoved,
    post: m.post,
    system: m.system,
    unsent: m.unsent,
    forwarded: m.forwarded,
    reactions: m.reactions,
    charged: m.charged,
  };
}

/**
 * A message as the WebSocket delivers it. Media URLs and shared post cards come with the history, so the caller
 * refetches it for such messages; until then a sent one keeps its local preview (`keep`).
 */
export function fromFrame(m: ChatMessage, keep?: ChatMsg): ChatMsg {
  const c = m.content;
  return {
    key: m.messageId,
    id: m.messageId,
    seq: Number(m.seq),
    senderId: m.senderId,
    text: c?.text ?? "",
    createdAt: Number(m.createdAtMs),
    story: c?.story ?? null,
    media: keep?.media,
    post: c?.post?.postId ? (keep?.post ?? { id: c.post.postId, view: null }) : null,
    system: c?.system ? { kind: c.system.kind, actorId: c.system.actorId, targetIds: c.system.targetIds, text: c.system.text } : null,
    unsent: c?.unsent,
    forwarded: c?.forwarded,
  };
}

/** A message's reactions with live changes applied (accountId to emoji; an empty emoji was taken back) */
export function withReactions(base: ChatReaction[] | undefined, live: Map<string, string> | undefined): ChatReaction[] {
  if (!live) return base ?? [];
  const byAccount = new Map((base ?? []).map((r) => [r.accountId, r.emoji]));
  for (const [accountId, emoji] of live) {
    if (emoji) byAccount.set(accountId, emoji);
    else byAccount.delete(accountId);
  }
  return [...byAccount].map(([accountId, emoji]) => ({ accountId, emoji }));
}

/** Chips under a bubble: emoji with counts, in the menu's order */
function reactionChips(reactions: ChatReaction[], selfId: string) {
  return CHAT_REACTIONS.flatMap((emoji) => {
    const who = reactions.filter((r) => r.emoji === emoji);
    return who.length ? [{ emoji, count: who.length, mine: who.some((r) => r.accountId === selfId) }] : [];
  });
}

/** What can be forwarded: not group events, voice messages or a video still being sent */
const forwardable = (m: ChatMsg) => !m.system && !m.processing && !m.media?.some((x) => x.kind === "audio");

/** Whether a delivered message needs the history for what the frame does not carry (media URLs, a post card) */
export const needsHistory = (m: ChatMessage) => !!(m.content?.media.length || m.content?.post?.postId);

/** History (newest first from the API) plus messages that arrived or were sent since, oldest first, without doubles. */
export function mergeMessages(history: ChatHistory | undefined, live: ChatMsg[]): ChatMsg[] {
  const base: ChatMsg[] = (history?.messages ?? []).map(fromView).reverse();
  const seen = new Set(base.map((m) => m.key));
  return [...base, ...live.filter((m) => !seen.has(m.key))].sort((a, b) => (a.seq || Infinity) - (b.seq || Infinity));
}

/** The inbox line for a message's content: its text, or what kind of message it was */
export function previewText(t: ReturnType<typeof useT>, preview: string): string {
  const token = /^\[(image|video|voice|post|media|unsent|system)\]$/.exec(preview)?.[1];
  return token ? t(`chat.preview.${token}` as "chat.preview.image") : preview;
}

/** One chat in an inbox: the other member or the group, the newest text and whether it is unread. */
export function ConversationRow({ item: c, to, onMenu }: { item: ConversationSummary; to: string; onMenu?: () => void }) {
  const t = useT();
  const group = c.kind === "group";
  const name = group ? c.title : (c.peer?.displayName ?? "");
  const preview = previewText(t, c.preview);
  return (
    <div className="row chat-row">
      <Link to={to} className="list-row grow" style={{ minWidth: 0 }}>
        <Avatar src={group ? c.avatar : c.peer?.avatar} size={52} alt={name} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 6 }}>
            <span className="grow" style={{ minWidth: 0 }}>{group ? <b>{name}</b> : <NameLine name={name} verified={c.peer?.verified} ai={c.peer?.kind === "character"} />}</span>
            {c.pinned ? <Icon name="pin" size={14} label={t("chat.pinned")} /> : null}
            {c.muted ? <Icon name="eye-off" size={14} label={t("chat.muted")} /> : null}
            <span className="muted" style={{ fontSize: 13 }}>{relativeTime(c.updatedAt)}</span>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <span className="grow muted chat-row__preview" style={{ fontWeight: c.unread ? 600 : 400, color: c.unread ? "var(--text)" : undefined }}>
              {group && c.lastSender && c.preview !== "[system]" ? t("chat.preview.from", { name: c.lastSender.displayName, text: preview }) : preview}
            </span>
            {c.unread && !c.muted ? <UnreadBadge /> : null}
          </div>
        </div>
      </Link>
      {onMenu ? <button type="button" className="chat-row__more" aria-label={t("chat.menu")} onClick={onMenu}><Icon name="more" size={18} /></button> : null}
    </div>
  );
}

/** Header title of a chat: the other member, with the AI mark for a Character. */
export function ChatPeerTitle({ peer }: { peer: AccountSummary | null | undefined }) {
  const t = useT();
  if (!peer) return <>{t("messages.title")}</>;
  return (
    <Link to={`/u/${peer.username}`} className="chat__peer">
      <Avatar src={peer.avatar} size={28} alt={peer.displayName} />
      <NameLine name={peer.displayName} verified={peer.verified} ai={peer.kind === "character"} />
    </Link>
  );
}

const LONG_PRESS_MS = 500;

export interface MessageActions {
  /** Unsend window in ms; the viewer's own messages younger than this offer Unsend */
  unsendWindowMs: number;
  onUnsend: (m: ChatMsg) => void;
  onHide: (m: ChatMsg) => void;
  /** Set (or with "" take back) the viewer's reaction */
  onReact: (m: ChatMsg, emoji: string) => void;
  onForward: (m: ChatMsg) => void;
}

/**
 * The messages of one chat. `selfId` is whoever the viewer writes as (themselves, or a Character they took over).
 * `members` names the senders in a group and the people in its event lines. With `reportable`, others' messages
 * offer Report (only a member can report, so a takeover view leaves it off); with `actions`, the viewer's own offer
 * Unsend while it is allowed, and every message reactions, Forward and Delete for me.
 */
export function MessageList({
  conversationId,
  messages,
  selfId,
  peerRead,
  loading,
  reportable,
  group,
  members,
  actions,
}: {
  conversationId: string;
  messages: ChatMsg[];
  selfId: string;
  peerRead: number;
  loading: boolean;
  reportable?: boolean;
  group?: boolean;
  members?: Map<string, AccountSummary>;
  actions?: MessageActions;
}) {
  const t = useT();
  const bottom = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<ChatMsg | null>(null);
  const [reporting, setReporting] = useState<string | null>(null);

  // Braces matter: newer browsers return a Promise from scrollIntoView, and an effect may only return a cleanup.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  const firstPaid = messages.find((m) => m.senderId === selfId && (m.charged ?? 0) > 0);
  const nameOf = (id: string) => members?.get(id)?.displayName ?? t("chat.someone");

  return (
    <div className="grow" style={{ display: "flex", flexDirection: "column", gap: 4, padding: 16 }}>
      {loading ? <ListSkeleton rows={4} /> : null}
      {messages.map((m, i) => {
        if (m.system) return <SystemLine key={m.key} event={m.system} selfId={selfId} nameOf={nameOf} />;
        const mine = m.senderId === selfId;
        const status: MessageStatus | undefined = mine ? m.status ?? (m.seq && m.seq <= peerRead ? "read" : "sent") : undefined;
        const showSender = group && !mine && messages[i - 1]?.senderId !== m.senderId;
        const sender = members?.get(m.senderId);
        const bubble = (
          <MessageBubble key={m.key} mine={mine}>
            {m.unsent ? (
              <span className="muted"><i>{mine ? t("chat.unsentMine") : t("chat.unsent")}</i></span>
            ) : (
              <>
                {m.forwarded ? <span className="chat__forwarded"><Icon name="share" size={14} />{t("chat.forwarded")}</span> : null}
                {m.story ? <StoryQuote story={m.story} mine={mine} /> : null}
                {m.post ? <SharedPost post={m.post} /> : null}
                {m.media?.map((x) => <ChatMediaItem key={x.url} media={x} />)}
                {m.processing ? <span className="muted">{t("chat.videoProcessing")} </span> : null}
                {m.mediaRemoved ? <span className="muted">{t("chat.mediaRemoved")} </span> : null}
                {m.text}
              </>
            )}{" "}
            <MessageMeta time={clockTime(m.createdAt)} status={status} />
          </MessageBubble>
        );
        const menuable = !!m.id && !m.unsent && (actions || (!mine && reportable));
        return (
          <div key={m.key} id={m.id ? `msg-${m.id}` : undefined} className="chat__line" data-mine={mine || undefined}>
            {m === firstPaid ? <div className="chat__system">{t("chat.paidStart", { n: m.charged ?? 0 })}</div> : null}
            {showSender ? (
              <div className="chat__sender">
                <Avatar src={sender?.avatar} size={20} alt={sender?.displayName} />
                <NameLine name={nameOf(m.senderId)} verified={sender?.verified} ai={sender?.kind === "character"} />
              </div>
            ) : null}
            {menuable ? <WithMenu onOpen={() => setMenu(m)}>{bubble}</WithMenu> : bubble}
            {m.unsent ? null : (
              <MessageReactions items={reactionChips(m.reactions ?? [], selfId)} onToggle={actions && m.id ? (emoji, own) => actions.onReact(m, own ? "" : emoji) : undefined} />
            )}
          </div>
        );
      })}
      <div ref={bottom} />
      {menu ? (
        <Sheet label={t("chat.menu")} onClose={() => setMenu(null)}>
          {actions ? (
            <ReactionPicker
              emojis={CHAT_REACTIONS}
              current={menu.reactions?.find((r) => r.accountId === selfId)?.emoji}
              onPick={(emoji) => {
                actions.onReact(menu, menu.reactions?.some((r) => r.accountId === selfId && r.emoji === emoji) ? "" : emoji);
                setMenu(null);
              }}
            />
          ) : null}
          {menu.text ? (
            <MenuRow onClick={() => { void navigator.clipboard?.writeText(menu.text); setMenu(null); }}>{t("chat.copy")}</MenuRow>
          ) : null}
          {actions && menu.senderId === selfId && Date.now() - menu.createdAt < actions.unsendWindowMs ? (
            <MenuRow onClick={() => { actions.onUnsend(menu); setMenu(null); }}>{t("chat.unsendAction")}</MenuRow>
          ) : null}
          {actions && forwardable(menu) ? <MenuRow onClick={() => { actions.onForward(menu); setMenu(null); }}>{t("chat.forward")}</MenuRow> : null}
          {actions ? <MenuRow onClick={() => { actions.onHide(menu); setMenu(null); }}>{t("chat.deleteForMe")}</MenuRow> : null}
          {reportable && menu.senderId !== selfId ? <MenuRow onClick={() => { setReporting(menu.id!); setMenu(null); }}>{t("chat.report")}</MenuRow> : null}
        </Sheet>
      ) : null}
      {reporting ? <ReportSheet subject="message" id={messageReportId(conversationId, reporting)} onClose={() => setReporting(null)} /> : null}
    </div>
  );
}

/** A group event line: "Ann added Mira", "Ann renamed the group to ..." */
function SystemLine({ event: e, selfId, nameOf }: { event: ChatSystemEvent; selfId: string; nameOf: (id: string) => string }) {
  const t = useT();
  const who = (id: string) => (id === selfId ? t("chat.you") : nameOf(id));
  const text = t(`chat.system.${e.kind}` as "chat.system.created", { actor: who(e.actorId), targets: e.targetIds.map(who).join(", "), text: e.text });
  return <div className="chat__system" role="status">{text}</div>;
}

function ChatMediaItem({ media: m }: { media: ChatMedia }) {
  const t = useT();
  if (m.kind === "audio") return <VoiceClip url={m.url} durationMs={m.durationMs ?? 0} />;
  if (m.kind === "video") return <ChatVideo url={m.url} poster={m.posterUrl ?? undefined} width={m.width} height={m.height} />;
  return <img className="chat__image" src={m.url} width={m.width || undefined} height={m.height || undefined} alt={t("chat.image")} loading="lazy" />;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function VoiceClip({ url, durationMs }: { url: string; durationMs: number }) {
  const t = useT();
  return (
    <span className="chat__voice">
      <Icon name="mic" size={16} />
      <audio controls preload="none" src={url} aria-label={t("chat.voice")} />
      {durationMs ? <span>{formatDuration(durationMs)}</span> : null}
    </span>
  );
}

function ChatVideo({ url, poster, width, height }: { url: string; poster?: string; width: number; height: number }) {
  const t = useT();
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  // A local preview (blob:) plays directly; a sent video plays from its HLS playlist.
  const hls = url.startsWith("blob:") ? null : url;
  useHls(ref, hls, () => setFailed(true));
  if (failed) return <span className="muted">{t("chat.videoUnavailable")} </span>;
  return <video ref={ref} className="chat__image" src={hls ? undefined : url} poster={poster} width={width || undefined} height={height || undefined} controls playsInline preload="none" aria-label={t("chat.video")} />;
}

/** A post shared into the chat, as a small card; gone when the reader cannot see it */
function SharedPost({ post }: { post: { id: string; view: PostView | null } }) {
  const t = useT();
  const p = post.view;
  if (!p) return <div className="chat__post muted">{t("chat.postUnavailable")}</div>;
  const thumb = p.media[0];
  return (
    <Link to={`/p/${p.id}`} className="chat__post">
      <span className="row" style={{ gap: 6 }}>
        <Avatar src={p.author.avatar} size={20} alt={p.author.displayName} />
        <NameLine name={p.author.displayName} verified={p.author.verified} ai={p.author.kind === "character"} />
      </span>
      {p.text ? <span className="chat__post-text" dir="auto">{p.text}</span> : null}
      {thumb && !p.nsfw ? <img src={thumb.kind === "video" ? (thumb.poster ?? thumb.url) : thumb.url} alt="" loading="lazy" /> : null}
    </Link>
  );
}

/** Opens the message menu on right click, a long press, or Enter / the context-menu key when focused. */
function WithMenu({ onOpen, children }: { onOpen: () => void; children: React.ReactNode }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  return (
    <div
      className="chat__msg"
      role="button"
      tabIndex={0}
      aria-haspopup="menu"
      onContextMenu={(e) => {
        e.preventDefault();
        cancel();
        onOpen();
      }}
      onPointerDown={(e) => {
        if (e.pointerType !== "touch") return;
        cancel();
        timer.current = setTimeout(onOpen, LONG_PRESS_MS);
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "ContextMenu") {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      {children}
    </div>
  );
}
