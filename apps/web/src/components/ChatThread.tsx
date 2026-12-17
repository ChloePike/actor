import type { AccountSummary, LinkMap, ChatHistory, ChatMessageView, ChatPlace, ChatReaction, ChatReplyRef, ChatSystemEvent, ConversationSummary, PostView, SoundView } from "@app/contracts";
import { CHAT_REACTIONS, messageReportId } from "@app/contracts";
import { MediaKind, type ChatMessage } from "@app/contracts/realtime";
import { useT } from "@app/i18n/react";
import { Avatar, Icon, MenuRow, Menu, MessageBubble, MessageMeta, MessageReactions, NameLine, NsfwMask, ReactionPicker, UnreadBadge, type MenuPoint, type MessageStatus } from "@app/ui";
import { Fragment, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { clockTime, formatDuration } from "../lib/format.ts";
import { useSession } from "../lib/session.tsx";
import { StoryQuote, type StoryRef } from "./StoryQuote.tsx";
import { ImageViewer, morphPhoto } from "./ImageViewer.tsx";
import { VideoPlayer } from "./Player.tsx";
import { ReportSheet } from "./Report.tsx";
import { SoundCardBody } from "./SoundCard.tsx";
import "./chat.css";
import { Linkify } from "./Linkify.tsx";

export interface ChatMedia { url: string; width: number; height: number; kind: "image" | "video" | "audio"; durationMs?: number; posterUrl?: string | null; nsfw?: boolean }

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
  replyTo?: ChatReplyRef | null;
  contact?: { id: string; account: AccountSummary | null } | null;
  place?: ChatPlace | null;
  sound?: { id: string; view: SoundView | null } | null;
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
    media: m.media.map((x) => ({ url: x.url, width: x.width, height: x.height, kind: KIND[x.kind] ?? "image", durationMs: x.durationMs, posterUrl: x.posterUrl, nsfw: x.nsfw })),
    mediaRemoved: m.mediaRemoved,
    post: m.post,
    replyTo: m.replyTo,
    contact: m.contact,
    place: m.place,
    sound: m.sound,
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
    replyTo: c?.reply?.messageId ? { id: c.reply.messageId, senderId: c.reply.senderId, text: c.reply.text } : null,
    contact: c?.account?.accountId ? (keep?.contact ?? { id: c.account.accountId, account: null }) : null,
    place: c?.place?.label ? { label: c.place.label, placeId: c.place.placeId || null, lat: c.place.placeId ? c.place.lat : null, lng: c.place.placeId ? c.place.lng : null } : null,
    sound: c?.sound?.soundId ? (keep?.sound ?? { id: c.sound.soundId, view: null }) : null,
    system: c?.system ? { kind: c.system.kind, actorId: c.system.actorId, targetIds: c.system.targetIds, text: c.system.text } : null,
    unsent: c?.unsent,
    forwarded: c?.forwarded,
    charged: keep?.charged,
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

/** Whether a delivered message needs the history for what the frame does not carry (media URLs, post, contact and sound cards) */
export const needsHistory = (m: ChatMessage) => !!(m.content?.media.length || m.content?.post?.postId || m.content?.account?.accountId || m.content?.sound?.soundId);

/** History (newest first from the API) plus messages that arrived or were sent since, oldest first, without doubles. */
export function mergeMessages(history: ChatHistory | undefined, live: ChatMsg[]): ChatMsg[] {
  const base: ChatMsg[] = (history?.messages ?? []).map(fromView).reverse();
  const seen = new Set(base.map((m) => m.key));
  return [...base, ...live.filter((m) => !seen.has(m.key))].sort((a, b) => (a.seq || Infinity) - (b.seq || Infinity));
}

/** The inbox line for a message's content: its text, or what kind of message it was */
export function previewText(t: ReturnType<typeof useT>, preview: string): string {
  const token = /^\[(image|video|voice|post|contact|location|music|media|unsent|system)\]$/.exec(preview)?.[1];
  return token ? t(`chat.preview.${token}` as "chat.preview.image") : preview;
}

/** One chat in an inbox (board Messages): the other member or the group, the newest text and how many are unread. */
export function ConversationRow({ item: c, to, active, onMenu }: { item: ConversationSummary; to: string; active?: boolean; onMenu?: (at: MenuPoint | HTMLElement) => void }) {
  const t = useT();
  const group = c.kind === "group";
  const name = group ? c.title : (c.peer?.displayName ?? "");
  const preview = previewText(t, c.preview);
  const unread = c.unread ? Math.max(1, c.lastSeq - c.lastReadSeq) : 0;
  const press = useMenuPress(onMenu);
  return (
    <div className="chat-row" {...press}>
      <Link to={to} className="chat-row__link" aria-current={active || undefined}>
        {group && !c.avatar ? (
          <span className="chat-row__group" aria-hidden>
            <Avatar size={32} />
            <span><Avatar src={c.lastSender?.avatar} size={28} /></span>
          </span>
        ) : (
          <Avatar src={group ? c.avatar : c.peer?.avatar} size={48} alt={name} />
        )}
        <span className="chat-row__body">
          <span className="chat-row__top">
            <span className="chat-row__name">{group ? <NameLine name={name} /> : <NameLine name={name} verified={c.peer?.verified} ai={c.peer?.kind === "character"} />}</span>
            {c.pinned ? <Icon name="pin" size={14} label={t("chat.pinned")} /> : null}
            {c.muted ? <Icon name="eye-off" size={14} label={t("chat.muted")} /> : null}
            <span className="chat-row__time">
              {c.receipt ? <Icon name={c.receipt} size={16} strong label={t(`chat.status.${c.receipt}`)} /> : null}
              {inboxTime(t, c.updatedAt)}
            </span>
          </span>
          <span className="chat-row__bottom">
            <span className="chat-row__preview" data-unread={unread ? "" : undefined}>
              {group && c.lastSender && c.preview !== "[system]" ? t("chat.preview.from", { name: c.lastSender.displayName, text: preview }) : preview}
            </span>
            {unread && !c.muted ? <UnreadBadge count={unread} label={t("chat.unreadCount", { n: unread })} /> : null}
          </span>
        </span>
      </Link>
      {onMenu ? <button type="button" className="chat-row__more" aria-label={t("chat.menu")} onClick={(e) => onMenu(e.currentTarget)}><Icon name="more" size={18} /></button> : null}
    </div>
  );
}

/** Inbox times as the board writes them: "2 min", "1 h", "Yesterday", a weekday, then a date */
function inboxTime(t: ReturnType<typeof useT>, ms: number): string {
  const locale = document.documentElement.lang || undefined;
  const diff = Date.now() - ms;
  if (diff < 60_000) return t("chat.time.now");
  if (diff < 3_600_000) return t("chat.time.minutes", { n: Math.floor(diff / 60_000) });
  const days = dayDiff(ms);
  if (days === 0) return t("chat.time.hours", { n: Math.floor(diff / 3_600_000) });
  if (days === 1) return t("chat.day.yesterday");
  if (days < 7) return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(ms);
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(ms);
}

/** Whole calendar days between a time and today, in the viewer's time zone */
function dayDiff(ms: number): number {
  const a = new Date(ms);
  const b = new Date();
  return Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime() - new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime()) / 86_400_000);
}

/** The divider between days in a chat: Today, Yesterday, a weekday, then a date */
function dayLabel(t: ReturnType<typeof useT>, ms: number): string {
  const locale = document.documentElement.lang || undefined;
  const days = dayDiff(ms);
  if (days === 0) return t("chat.day.today");
  if (days === 1) return t("chat.day.yesterday");
  if (days < 7) return new Intl.DateTimeFormat(locale, { weekday: "long" }).format(ms);
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: days > 300 ? "numeric" : undefined }).format(ms);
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

/**
 * Right click or a long press opens a menu at that point. A long press that opened it swallows the click that follows, so a row
 * that is also a link does not navigate.
 */
export function useMenuPress(onOpen?: (at: MenuPoint) => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  if (!onOpen) return {};
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  return {
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      cancel();
      onOpen({ x: e.clientX, y: e.clientY });
    },
    onPointerDown: (e: React.PointerEvent) => {
      fired.current = false;
      if (e.pointerType !== "touch") return;
      cancel();
      const at = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => {
        fired.current = true;
        onOpen(at);
      }, LONG_PRESS_MS);
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    onClickCapture: (e: React.MouseEvent) => {
      if (!fired.current) return;
      fired.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}

export interface MessageActions {
  /** Unsend window in ms; the viewer's own messages younger than this offer Unsend */
  unsendWindowMs: number;
  onUnsend: (m: ChatMsg) => void;
  onHide: (m: ChatMsg) => void;
  /** Set (or with "" take back) the viewer's reaction */
  onReact: (m: ChatMsg, emoji: string) => void;
  onForward: (m: ChatMsg) => void;
  /** Quote the message in the composer */
  onReply: (m: ChatMsg) => void;
  /** Sends a failed message again */
  onRetry?: (m: ChatMsg) => void;
}

/** Media sent on their own show without a bubble, the time on a label over them (board Chat, ChatStates). */
const bare = (m: ChatMsg) => !!m.media?.length && !m.text && !m.story && !m.post && !m.replyTo && !m.forwarded && !m.unsent && m.media.every((x) => x.kind !== "audio");

/** Saves a picture; where the media host does not allow reading it from the page, it opens in a new tab instead. */
async function saveImage(url: string) {
  try {
    const blob = await (await fetch(url, { mode: "cors" })).blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = url.split("/").pop()?.split("?")[0] || "image";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch {
    window.open(url, "_blank", "noopener");
  }
}

/**
 * The messages of one chat. `selfId` is whoever the viewer writes as (themselves, or a Character they took over).
 * `members` names the senders in a group and the people in its event lines. With `reportable`, others' messages
 * offer Report (only a member can report, so a takeover view leaves it off); with `actions`, the viewer's own offer
 * Unsend while it is allowed, and every message reactions, Forward and Delete for me. `intro` sits above the first
 * message (the AI disclosure line), `typing` below the last.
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
  intro,
  typing,
  links,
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
  /** Short URLs of the links in the loaded history; live messages go through /l?u= */
  links?: LinkMap;
  intro?: React.ReactNode;
  typing?: string | null;
}) {
  const t = useT();
  const bottom = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<ChatMsg | null>(null);
  const [menuAt, setMenuAt] = useState<MenuPoint | null>(null);
  const [reporting, setReporting] = useState<string | null>(null);

  // Braces matter: newer browsers return a Promise from scrollIntoView, and an effect may only return a cleanup.
  const settled = useRef(false);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end", behavior: settled.current && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto" });
    settled.current = !loading;
  }, [messages.length, typing, loading]);
  // Messages from before the chat opened stand still; later ones rise in
  const openedAt = useRef(Date.now());

  const firstPaid = messages.find((m) => m.senderId === selfId && (m.charged ?? 0) > 0);
  const nameOf = (id: string) => members?.get(id)?.displayName ?? t("chat.someone");

  if (loading) return <ThreadSkeleton />;
  return (
    <div className="chat__thread">
      {intro}
      {messages.map((m, i) => {
        const prev = messages[i - 1];
        const day = !prev || dayDiff(prev.createdAt) !== dayDiff(m.createdAt) ? <div className="chat__system">{dayLabel(t, m.createdAt)}</div> : null;
        if (m.system) return <Fragment key={m.key}>{day}<SystemLine event={m.system} selfId={selfId} nameOf={nameOf} /></Fragment>;
        const mine = m.senderId === selfId;
        const status: MessageStatus | undefined = mine ? m.status ?? (m.seq && m.seq <= peerRead ? "read" : "sent") : undefined;
        const next = messages[i + 1];
        const showSender = group && !mine && (prev?.senderId !== m.senderId || !!prev?.system);
        const lastOfRun = !next || next.senderId !== m.senderId || !!next.system;
        const sender = members?.get(m.senderId);
        const meta = <MessageMeta time={clockTime(m.createdAt)} status={status} />;
        const body = bare(m) ? (
          <span className="chat__media">
            {m.media!.map((x) => <ChatMediaItem key={x.url} media={x} />)}
            {m.media!.length === 1 && m.media![0]!.kind === "video" && m.media![0]!.durationMs ? (
              <span className="chat__pill chat__pill--start"><Icon name="shorts" size={16} />{formatDuration(m.media![0]!.durationMs)}</span>
            ) : null}
            <span className="chat__pill chat__pill--end">{meta}</span>
          </span>
        ) : (
          <MessageBubble mine={mine}>
            {m.unsent ? (
              <i className="chat__muted">{mine ? t("chat.unsentMine") : t("chat.unsent")}</i>
            ) : (
              <>
                {m.forwarded ? <span className="chat__forwarded"><Icon name="share" size={14} />{t("chat.forwarded")}</span> : null}
                {m.replyTo ? <ReplyQuote reply={m.replyTo} name={m.replyTo.senderId === selfId ? t("chat.you") : nameOf(m.replyTo.senderId)} /> : null}
                {m.story ? <StoryQuote story={m.story} mine={mine} /> : null}
                {m.post ? <SharedPost post={m.post} /> : null}
                {m.contact ? <ContactCard contact={m.contact} /> : null}
                {m.place ? <PlaceLine place={m.place} /> : null}
                {m.sound ? <SharedSound sound={m.sound} /> : null}
                {m.media?.map((x) => <ChatMediaItem key={x.url} media={x} />)}
                {m.processing ? <span className="chat__muted">{t("chat.videoProcessing")} </span> : null}
                {m.mediaRemoved ? <span className="chat__muted">{t("chat.mediaRemoved")} </span> : null}
                {m.text ? <Linkify text={m.text} links={links} /> : null}
              </>
            )}
          </MessageBubble>
        );
        const menuable = !!m.id && !m.unsent && (actions || (!mine && reportable));
        return (
          <Fragment key={m.key}>
            {day}
            {m === firstPaid ? <div className="chat__system">{t("chat.paidStart", { n: m.charged ?? 0 })}</div> : null}
            <div id={m.id ? `msg-${m.id}` : undefined} className="chat__line" data-mine={mine || undefined} data-new={m.createdAt >= openedAt.current || undefined} data-group={(group && !mine) || undefined}>
              {group && !mine ? (
                <span className="chat__avatar">{lastOfRun ? <Avatar src={sender?.avatar} size={28} alt={sender?.displayName} /> : null}</span>
              ) : null}
              <div className="chat__stack">
              {showSender ? (
                <div className="chat__sender">
                  <NameLine name={nameOf(m.senderId)} verified={sender?.verified} ai={sender?.kind === "character"} />
                </div>
              ) : null}
              <div className="chat__row">
                {menuable ? <WithMenu onOpen={(at) => { setMenuAt(at); setMenu(m); }}>{body}</WithMenu> : body}
                {bare(m) ? null : meta}
              </div>
              {m.unsent ? null : (
                <MessageReactions items={reactionChips(m.reactions ?? [], selfId)} onToggle={actions && m.id ? (emoji, own) => actions.onReact(m, own ? "" : emoji) : undefined} />
              )}
              {m.status === "failed" ? (
                <span className="chat__failed" role="alert">
                  {t("chat.notSent")}
                  {actions?.onRetry ? <> · <button type="button" onClick={() => actions.onRetry!(m)}>{t("common.retry")}</button></> : null}
                </span>
              ) : null}
              </div>
            </div>
          </Fragment>
        );
      })}
      {typing ? <div className="chat__typing sui-enter-fade" aria-live="polite">{typing}<span className="chat__dots" aria-hidden><i /><i /><i /></span></div> : null}
      <div ref={bottom} />
      {menu ? (
        <Menu anchor={menuAt} label={t("chat.menu")} onClose={() => setMenu(null)}>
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
          {actions && !menu.processing ? <MenuRow onClick={() => { actions.onReply(menu); setMenu(null); }}>{t("chat.reply")}</MenuRow> : null}
          {menu.text ? (
            <MenuRow onClick={() => { void navigator.clipboard?.writeText(menu.text); setMenu(null); }}>{t("chat.copy")}</MenuRow>
          ) : null}
          {actions && forwardable(menu) ? <MenuRow onClick={() => { actions.onForward(menu); setMenu(null); }}>{t("chat.forward")}</MenuRow> : null}
          {menu.media?.some((x) => x.kind === "image" && !x.url.startsWith("blob:")) ? (
            <MenuRow onClick={() => { for (const x of menu.media!) if (x.kind === "image") void saveImage(x.url); setMenu(null); }}>{t("chat.saveImage")}</MenuRow>
          ) : null}
          {actions && menu.senderId === selfId && Date.now() - menu.createdAt < actions.unsendWindowMs ? (
            <MenuRow onClick={() => { actions.onUnsend(menu); setMenu(null); }}>{t("chat.unsendAction")}</MenuRow>
          ) : null}
          {actions ? <MenuRow description={t("chat.deleteForMeHint")} onClick={() => { actions.onHide(menu); setMenu(null); }}>{t("chat.delete")}</MenuRow> : null}
          {reportable && menu.senderId !== selfId ? <MenuRow onClick={() => { setReporting(menu.id!); setMenu(null); }}>{t("chat.report")}</MenuRow> : null}
        </Menu>
      ) : null}
      {reporting ? <ReportSheet subject="message" id={messageReportId(conversationId, reporting)} onClose={() => setReporting(null)} /> : null}
    </div>
  );
}

/** Loading thread (board SkChat): bubbles on both sides */
const SKELETON_BUBBLES: Array<[mine: boolean, width: string, height: number]> = [[true, "45%", 40], [false, "60%", 62], [false, "220px", 180], [true, "38%", 40], [false, "50%", 40], [true, "30%", 40]];
export function ThreadSkeleton() {
  const t = useT();
  return (
    <div className="chat__thread" role="status" aria-label={t("common.loading")}>
      {SKELETON_BUBBLES.map(([mine, w, h], i) => (
        <span key={i} className="chat__skel" data-mine={mine || undefined} style={{ width: w, height: h }} />
      ))}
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

/**
 * One picture, video or voice message. NSFW pictures and videos follow the reader's `nsfwDisplay`: shown, blurred
 * until tapped, or with "hide" (and for minors) covered for good.
 */
function ChatMediaItem({ media: m }: { media: ChatMedia }) {
  const t = useT();
  const { me } = useSession();
  const img = useRef<HTMLImageElement>(null);
  const [open, setOpen] = useState(false);
  if (m.kind === "audio") return <VoiceClip url={m.url} durationMs={m.durationMs ?? 0} />;
  const body =
    m.kind === "video" ? (
      <ChatVideo url={m.url} poster={m.posterUrl ?? undefined} width={m.width} height={m.height} />
    ) : (
      <button type="button" className="chat__photo" aria-label={t("chat.image")} onClick={() => morphPhoto(img.current ?? undefined, () => setOpen(true))}>
        <img ref={img} className="chat__image" src={m.url} width={m.width || undefined} height={m.height || undefined} alt="" loading="lazy" />
      </button>
    );
  const viewer = open ? <ImageViewer images={[{ ...m, kind: "image" }]} thumb={() => img.current ?? undefined} start={0} onClose={() => morphPhoto(img.current ?? undefined, () => setOpen(false), true)} /> : null;
  const display = me?.nsfwDisplay ?? "hide";
  if (!m.nsfw || display === "show") return <>{body}{viewer}</>;
  return <span className="chat__nsfw"><NsfwMask revealed={display === "hide" ? false : undefined}>{body}</NsfwMask>{viewer}</span>;
}

/** The message a reply answers; tapping it scrolls there when it is on screen */
function ReplyQuote({ reply, name }: { reply: ChatReplyRef; name: string }) {
  const t = useT();
  return (
    <button type="button" className="chat__reply" onClick={(e) => { e.stopPropagation(); document.getElementById(`msg-${reply.id}`)?.scrollIntoView({ block: "center" }); }}>
      <b>{name}</b>
      <span dir="auto">{previewText(t, reply.text)}</span>
    </button>
  );
}

/** An account shared as a card */
function ContactCard({ contact }: { contact: { id: string; account: AccountSummary | null } }) {
  const t = useT();
  const a = contact.account;
  if (!a) return <div className="chat__post chat__muted">{t("chat.contact.unavailable")}</div>;
  return (
    <Link to={`/u/${a.username}`} className="chat__post chat__card">
      <Avatar src={a.avatar} size={40} alt={a.displayName} />
      <span className="chat__card-text">
        <NameLine name={a.displayName} verified={a.verified} ai={a.kind === "character"} />
        <span className="chat__muted">@{a.username}</span>
      </span>
    </Link>
  );
}

/** A shared place: its label, and for a picked place a map link at its coordinates */
function PlaceLine({ place }: { place: ChatPlace }) {
  const body = (
    <>
      <Icon name="location" size={18} />
      <span dir="auto">{place.label}</span>
    </>
  );
  return place.lat != null && place.lng != null ? (
    <a className="chat__place" href={`https://www.openstreetmap.org/?mlat=${place.lat}&mlon=${place.lng}#map=16/${place.lat}/${place.lng}`} target="_blank" rel="noopener noreferrer">{body}</a>
  ) : (
    <span className="chat__place">{body}</span>
  );
}

/** A sound shared into the chat: its title and credit, linking to the sound page */
function SharedSound({ sound }: { sound: { id: string; view: SoundView | null } }) {
  const t = useT();
  const s = sound.view;
  if (!s) return <div className="chat__post chat__muted">{t("chat.sound.unavailable")}</div>;
  return (
    <Link to={`/sounds/${s.id}`} className="chat__post chat__card">
      <SoundCardBody sound={s} />
    </Link>
  );
}

/** Bar heights of the voice message waveform (board Chat); the recording itself is not analysed. */
const WAVE = [6, 12, 18, 10, 22, 14, 8, 16, 24, 12, 18, 8, 14, 20, 10, 6, 12, 16, 8, 6];

/** A voice message: play or pause, the waveform fills as it plays, then the length */
function VoiceClip({ url, durationMs }: { url: string; durationMs: number }) {
  const t = useT();
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (a.paused) void a.play().catch(() => setPlaying(false));
    else a.pause();
  };
  return (
    <span className="chat__voice">
      <button type="button" className="chat__voice-play" aria-label={t("chat.voicePlay")} aria-pressed={playing} onClick={toggle}>
        <Icon name="mic" size={18} />
      </button>
      <span className="chat__wave" aria-hidden>
        {WAVE.map((h, i) => <span key={i} style={{ height: h, opacity: i / WAVE.length < progress ? 1 : 0.4 }} />)}
      </span>
      <span className="chat__voice-time">{formatDuration(durationMs)}</span>
      <audio
        ref={audio}
        preload="none"
        src={url}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => { setPlaying(false); setProgress(0); }}
        onTimeUpdate={(e) => {
          const a = e.currentTarget;
          const total = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : durationMs / 1000;
          setProgress(total ? a.currentTime / total : 0);
        }}
      />
    </span>
  );
}

function ChatVideo({ url, poster, width, height }: { url: string; poster?: string; width: number; height: number }) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="chat__muted">{t("chat.videoUnavailable")} </span>;
  // A local preview (blob:) plays directly; a sent video plays from its HLS playlist.
  const source = url.startsWith("blob:") ? { src: url } : { hls: url };
  return <VideoPlayer {...source} className="chat__image" poster={poster} style={{ aspectRatio: width && height ? `${width} / ${height}` : "9 / 16" }} label={t("chat.video")} onFailed={() => setFailed(true)} />;
}

/** A post shared into the chat, as a small card; gone when the reader cannot see it */
function SharedPost({ post }: { post: { id: string; view: PostView | null } }) {
  const t = useT();
  const p = post.view;
  if (!p) return <div className="chat__post chat__muted">{t("chat.postUnavailable")}</div>;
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
function WithMenu({ onOpen, children }: { onOpen: (at: MenuPoint) => void; children: React.ReactNode }) {
  const press = useMenuPress(onOpen);
  return (
    <div
      className="chat__msg"
      role="button"
      tabIndex={0}
      aria-haspopup="menu"
      {...press}
      onKeyDown={(e) => {
        // Keys on something inside (a picture, a link) are its own
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === "ContextMenu") {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          onOpen({ x: r.left, y: r.bottom });
        }
      }}
    >
      {children}
    </div>
  );
}
