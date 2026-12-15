import type { AccountSummary, ChatHistory, ConversationSummary } from "@app/contracts";
import { messageReportId } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, MenuRow, MessageBubble, MessageMeta, NameLine, Sheet, UnreadBadge, type MessageStatus } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { clockTime, relativeTime } from "../lib/format.ts";
import { ListSkeleton } from "./States.tsx";
import { StoryQuote, type StoryRef } from "./StoryQuote.tsx";
import { ReportSheet } from "./Report.tsx";

export interface ChatMsg { key: string; id?: string; seq: number; senderId: string; text: string; createdAt: number; status?: MessageStatus; story?: StoryRef | null; media?: Array<{ url: string; width: number; height: number }>; mediaRemoved?: boolean }

/** History (newest first from the API) plus messages that arrived or were sent since, oldest first, without doubles. */
export function mergeMessages(history: ChatHistory | undefined, live: ChatMsg[]): ChatMsg[] {
  const base: ChatMsg[] = (history?.messages ?? []).map((m) => ({ key: m.id, id: m.id, seq: m.seq, senderId: m.senderId, text: m.text, createdAt: m.createdAt, story: m.story, media: m.media, mediaRemoved: m.mediaRemoved })).reverse();
  const seen = new Set(base.map((m) => m.key));
  return [...base, ...live.filter((m) => !seen.has(m.key))].sort((a, b) => (a.seq || Infinity) - (b.seq || Infinity));
}

/** One chat in an inbox: the other member, the newest text and whether it is unread. */
export function ConversationRow({ item: c, to }: { item: ConversationSummary; to: string }) {
  const t = useT();
  return (
    <Link to={to} className="list-row">
      <Avatar src={c.peer?.avatar} size={52} alt={c.peer?.displayName} />
      <div className="grow">
        <div className="row" style={{ gap: 6 }}>
          <span className="grow"><NameLine name={c.peer?.displayName ?? ""} verified={c.peer?.verified} ai={c.peer?.kind === "character"} /></span>
          <span className="muted" style={{ fontSize: 13 }}>{relativeTime(c.updatedAt)}</span>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <span className="grow muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: c.unread ? 600 : 400, color: c.unread ? "var(--text)" : undefined }}>
            {c.preview === "[media]" ? t("chat.media") : c.preview}
          </span>
          {c.unread ? <UnreadBadge /> : null}
        </div>
      </div>
    </Link>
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

/**
 * The messages of one chat. `selfId` is whoever the viewer writes as (themselves, or a Character they took over).
 * With `reportable`, the other side's messages open a menu (long press, right click, Enter) with Copy and Report;
 * only a member of the chat can report, so a takeover view leaves it off.
 */
export function MessageList({ conversationId, messages, selfId, peerRead, loading, reportable }: { conversationId: string; messages: ChatMsg[]; selfId: string; peerRead: number; loading: boolean; reportable?: boolean }) {
  const t = useT();
  const bottom = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<ChatMsg | null>(null);
  const [reporting, setReporting] = useState<string | null>(null);

  // Braces matter: newer browsers return a Promise from scrollIntoView, and an effect may only return a cleanup.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  return (
    <div className="grow" style={{ display: "flex", flexDirection: "column", gap: 4, padding: 16 }}>
      {loading ? <ListSkeleton rows={4} /> : null}
      {messages.map((m) => {
        const mine = m.senderId === selfId;
        const status: MessageStatus | undefined = mine ? m.status ?? (m.seq && m.seq <= peerRead ? "read" : "sent") : undefined;
        const bubble = (
          <MessageBubble key={m.key} mine={mine}>
            {m.story ? <StoryQuote story={m.story} mine={mine} /> : null}
            {m.media?.map((x) => <img key={x.url} className="chat__image" src={x.url} width={x.width || undefined} height={x.height || undefined} alt={t("chat.image")} loading="lazy" />)}
            {m.mediaRemoved ? <span className="muted">{t("chat.mediaRemoved")} </span> : null}
            {m.text} <MessageMeta time={clockTime(m.createdAt)} status={status} />
          </MessageBubble>
        );
        return !mine && reportable && m.id ? <WithMenu key={m.key} onOpen={() => setMenu(m)}>{bubble}</WithMenu> : bubble;
      })}
      <div ref={bottom} />
      {menu ? (
        <Sheet label={t("chat.menu")} onClose={() => setMenu(null)}>
          {menu.text ? (
            <MenuRow onClick={() => { void navigator.clipboard?.writeText(menu.text); setMenu(null); }}>{t("chat.copy")}</MenuRow>
          ) : null}
          <MenuRow onClick={() => { setReporting(menu.id!); setMenu(null); }}>{t("chat.report")}</MenuRow>
        </Sheet>
      ) : null}
      {reporting ? <ReportSheet subject="message" id={messageReportId(conversationId, reporting)} onClose={() => setReporting(null)} /> : null}
    </div>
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
