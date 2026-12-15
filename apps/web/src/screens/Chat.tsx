import { useT } from "@app/i18n/react";
import type { ChatHistory } from "@app/contracts";
import { Avatar, Composer, MessageBubble, MessageMeta, NameLine, type MessageStatus } from "@app/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { ErrorCode } from "@app/contracts/realtime";
import { ListSkeleton } from "../components/States.tsx";
import { StoryQuote, type StoryRef } from "../components/StoryQuote.tsx";
import { clockTime } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { realtime } from "../lib/realtime.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

interface Msg { key: string; seq: number; senderId: string; text: string; createdAt: number; status?: MessageStatus; story?: StoryRef | null; mediaRemoved?: boolean }

export default function Chat() {
  const t = useT();
  const { id = "" } = useParams();
  const { me } = useSession();
  const history = useApi<ChatHistory>(["chat", id], `/chat/conversations/${id}/messages`);
  const peer = history.data?.peer;
  const [live, setLive] = useState<Msg[]>([]);
  const [peerRead, setPeerRead] = useState(0);
  const [payment, setPayment] = useState<number | null>(null);
  const [chatLimit, setChatLimit] = useState<number | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!history.data || !me) return;
    const others = Object.entries(history.data.readUpTo).filter(([k]) => k !== me.id).map(([, v]) => v);
    setPeerRead(Math.max(0, ...others));
  }, [history.data, me]);

  useEffect(
    () =>
      realtime.on((f) => {
        if (f.body.case === "chatMessage" && f.body.value.conversationId === id) {
          const m = f.body.value;
          setLive((list) => {
            // The optimistic copy is keyed by clientId; a frame can arrive twice (ack and fan-out), so drop both keys.
            const rest = list.filter((x) => x.key !== m.clientId && x.key !== m.messageId);
            return [...rest, { key: m.messageId, seq: Number(m.seq), senderId: m.senderId, text: m.content?.text ?? "", createdAt: Number(m.createdAtMs), story: m.content?.story ?? null }];
          });
          realtime.send({ case: "markRead", value: { conversationId: id, upToSeq: m.seq } });
        }
        if (f.body.case === "readReceipt" && f.body.value.conversationId === id && f.body.value.readerId !== me?.id) setPeerRead(Number(f.body.value.upToSeq));
      }),
    [id, me?.id],
  );

  const messages = useMemo(() => {
    const base: Msg[] = (history.data?.messages ?? []).map((m) => ({ key: m.id, seq: m.seq, senderId: m.senderId, text: m.text, createdAt: m.createdAt, story: m.story, mediaRemoved: m.mediaRemoved })).reverse();
    const seen = new Set(base.map((m) => m.key));
    return [...base, ...live.filter((m) => !seen.has(m.key))].sort((a, b) => (a.seq || Infinity) - (b.seq || Infinity));
  }, [history.data, live]);

  // Braces matter: newer browsers return a Promise from scrollIntoView, and an effect may only return a cleanup.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  const send = async (text: string, maxPrice = 0) => {
    const clientId = crypto.randomUUID();
    setLive((l) => [...l, { key: clientId, seq: 0, senderId: me?.id ?? "", text, createdAt: Date.now(), status: "sending" }]);
    try {
      const f = await realtime.request({ case: "sendMessage", value: { conversationId: id, clientId, content: { text, maxPricePoints: maxPrice } } });
      if (f.body.case === "messageAccepted") {
        const a = f.body.value;
        setLive((l) => l.map((m) => (m.key === clientId ? { ...m, key: a.messageId, seq: Number(a.seq), status: "sent" } : m)));
      } else if (f.body.case === "error" && f.body.value.code === ErrorCode.PAYMENT_REQUIRED) {
        setLive((l) => l.filter((m) => m.key !== clientId));
        setPayment(Number(f.body.value.message.split(":")[1] ?? 0));
      } else if (f.body.case === "error" && f.body.value.code === ErrorCode.CHAT_LIMIT) {
        setLive((l) => l.filter((m) => m.key !== clientId));
        setChatLimit(Number(f.body.value.message.split(":")[1] ?? 0));
      } else throw new Error("rejected");
    } catch {
      setLive((l) => l.map((m) => (m.key === clientId ? { ...m, status: "failed" } : m)));
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", minHeight: "100dvh" }}>
      <PageHeader
        back
        title={
          peer ? (
            <Link to={`/u/${peer.username}`} className="chat__peer">
              <Avatar src={peer.avatar} size={28} alt={peer.displayName} />
              <NameLine name={peer.displayName} verified={peer.verified} ai={peer.kind === "character"} />
            </Link>
          ) : (
            t("messages.title")
          )
        }
      />
      <div className="grow" style={{ display: "flex", flexDirection: "column", gap: 4, padding: 16 }}>
        {history.isPending ? <ListSkeleton rows={4} /> : null}
        {messages.map((m) => {
          const mine = m.senderId === me?.id;
          const status: MessageStatus | undefined = mine ? m.status ?? (m.seq && m.seq <= peerRead ? "read" : "sent") : undefined;
          return (
            <MessageBubble key={m.key} mine={mine}>
              {m.story ? <StoryQuote story={m.story} mine={mine} /> : null}
              {m.mediaRemoved ? <span className="muted">{t("chat.mediaRemoved")} </span> : null}
              {m.text} <MessageMeta time={clockTime(m.createdAt)} status={status} />
            </MessageBubble>
          );
        })}
        <div ref={bottom} />
      </div>
      {payment !== null ? (
        <div className="page-section muted">{t("chat.paymentRequired", { n: payment })}</div>
      ) : null}
      {chatLimit !== null ? (
        <div className="page-section stack" role="alert" style={{ gap: 4 }}>
          <b>{t("error.chat_limit")}</b>
          <span className="muted">{t("chat.limitText", { n: chatLimit })}</span>
          <Link to="/membership">{t("membership.title")}</Link>
        </div>
      ) : null}
      <div style={{ position: "sticky", bottom: 0, background: "var(--bg)" }}>
        <Composer onSend={(text) => void send(text, payment ?? 0)} />
      </div>
    </div>
  );
}
