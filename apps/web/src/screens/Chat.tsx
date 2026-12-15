import { useT } from "@app/i18n/react";
import type { ChatHistory, PreviouslyView } from "@app/contracts";
import { Composer } from "@app/ui";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { ErrorCode } from "@app/contracts/realtime";
import { ChatPeerTitle, MessageList, mergeMessages, type ChatMsg } from "../components/ChatThread.tsx";
import { PreviouslyCard } from "../components/Previously.tsx";
import { ErrorView } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { realtime } from "../lib/realtime.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

export default function Chat() {
  const t = useT();
  const { id = "" } = useParams();
  const { me } = useSession();
  const history = useApi<ChatHistory>(["chat", id], `/chat/conversations/${id}/messages`);
  const peer = history.data?.peer;
  // Only a chat with a Character has a "previously on" card.
  const previously = useApi<PreviouslyView>(["chat", id, "previously"], `/chat/conversations/${id}/previously`, peer?.kind === "character");
  const [closed, setClosed] = useState(false);
  const [live, setLive] = useState<ChatMsg[]>([]);
  const [peerRead, setPeerRead] = useState(0);
  const [payment, setPayment] = useState<number | null>(null);
  const [chatLimit, setChatLimit] = useState<number | null>(null);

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
            return [...rest, { key: m.messageId, id: m.messageId, seq: Number(m.seq), senderId: m.senderId, text: m.content?.text ?? "", createdAt: Number(m.createdAtMs), story: m.content?.story ?? null }];
          });
          realtime.send({ case: "markRead", value: { conversationId: id, upToSeq: m.seq } });
        }
        if (f.body.case === "readReceipt" && f.body.value.conversationId === id && f.body.value.readerId !== me?.id) setPeerRead(Number(f.body.value.upToSeq));
      }),
    [id, me?.id],
  );

  const messages = useMemo(() => mergeMessages(history.data, live), [history.data, live]);

  const send = async (text: string, maxPrice = 0) => {
    const clientId = crypto.randomUUID();
    setLive((l) => [...l, { key: clientId, seq: 0, senderId: me?.id ?? "", text, createdAt: Date.now(), status: "sending" }]);
    try {
      const f = await realtime.request({ case: "sendMessage", value: { conversationId: id, clientId, content: { text, maxPricePoints: maxPrice } } });
      if (f.body.case === "messageAccepted") {
        const a = f.body.value;
        setLive((l) => l.map((m) => (m.key === clientId ? { ...m, key: a.messageId, id: a.messageId, seq: Number(a.seq), status: "sent" } : m)));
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
      <PageHeader back title={<ChatPeerTitle peer={peer} />} />
      {previously.data?.show && !closed ? <PreviouslyCard view={previously.data} peer={peer} onClose={() => setClosed(true)} /> : null}
      {history.error ? (
        <ErrorView error={history.error} onRetry={() => void history.refetch()} />
      ) : (
        <MessageList conversationId={id} messages={messages} selfId={me?.id ?? ""} peerRead={peerRead} loading={history.isPending} reportable />
      )}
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
