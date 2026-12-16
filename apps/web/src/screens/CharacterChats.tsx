import type { CharacterChatSent, CharacterSettings, ChatHistory, ConversationSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Composer, NameLine } from "@app/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { ChatPeerTitle, ConversationRow, MessageList, mergeMessages, type ChatMsg } from "../components/ChatThread.tsx";
import { Empty, ErrorView, ListSkeleton, QueryView } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { realtime } from "../lib/realtime.ts";
import { probe, upload } from "../lib/upload.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/** The watch on the Character's chat lapses after 5 minutes on the server; renewed well before. */
const WATCH_RENEW_MS = 2 * 60_000;
const TYPING_EVERY_MS = 3000;

/** /studio/:id/chats: the Character's inbox, for its owner and managers. */
export function CharacterChats() {
  const t = useT();
  const id = useParams().id!;
  const q = useApi<{ items: ConversationSummary[] }>(["character", id, "conversations"], `/characters/${id}/conversations`);
  return (
    <>
      <PageHeader back title={t("studio.chats.title")} />
      <QueryView query={q} skeleton={<ListSkeleton />} empty={(d) => (d.items.length ? null : <Empty icon="message" title="studio.chats.empty.title" text="studio.chats.empty.text" />)}>
        {(d) => d.items.map((c) => <ConversationRow key={c.conversationId} item={c} to={`/studio/${id}/chats/${c.conversationId}`} />)}
      </QueryView>
    </>
  );
}

/**
 * /studio/:id/chats/:conversationId: one chat, written as the Character (owner takeover). The owner's socket watches
 * the chat as the Character (an ownership-checked subscribe), so messages, receipts and typing arrive live, and reading
 * or typing here counts as the Character's.
 */
export function CharacterChat() {
  const t = useT();
  const { id = "", conversationId = "" } = useParams();
  const character = useApi<CharacterSettings>(["character", id], `/characters/${id}`);
  const history = useApi<ChatHistory>(["character", id, "chat", conversationId], `/characters/${id}/conversations/${conversationId}/messages`);
  const [live, setLive] = useState<ChatMsg[]>([]);
  const [peerRead, setPeerRead] = useState(0);
  const [error, setError] = useState<ApiError | null>(null);
  const messages = useMemo(() => mergeMessages(history.data, live), [history.data, live]);
  const self = character.data?.account;
  const lastTyping = useRef(0);
  const picker = useRef<HTMLInputElement>(null);
  const { refetch } = history;

  useEffect(() => {
    if (!history.data) return;
    setPeerRead((r) => Math.max(r, ...Object.entries(history.data.readUpTo).filter(([k]) => k !== id).map(([, v]) => v)));
  }, [history.data, id]);

  // Watch the chat as the Character while the screen is open; again after each reconnect, catching up from history.
  useEffect(() => {
    const topic = { kind: { case: "conversationId" as const, value: conversationId } };
    const watch = () => realtime.send({ case: "subscribe", value: { topic, asAccountId: id } });
    watch();
    const timer = setInterval(watch, WATCH_RENEW_MS);
    const off = realtime.on((f) => {
      if (f.body.case === "hello") {
        watch();
        void refetch();
      }
      if (f.body.case === "chatMessage" && f.body.value.conversationId === conversationId) {
        const m = f.body.value;
        // Image URLs come with the history, not the frame; until then a sent image keeps its local preview.
        if (m.content?.media.length) void refetch();
        setLive((list) => {
          const own = list.find((x) => x.key === m.clientId || x.key === m.messageId);
          return [
            ...list.filter((x) => x !== own),
            { key: m.messageId, id: m.messageId, seq: Number(m.seq), senderId: m.senderId, text: m.content?.text ?? "", createdAt: Number(m.createdAtMs), story: m.content?.story ?? null, media: own?.media },
          ];
        });
      }
      if (f.body.case === "readReceipt" && f.body.value.conversationId === conversationId && f.body.value.readerId !== id) setPeerRead(Number(f.body.value.upToSeq));
    });
    return () => {
      clearInterval(timer);
      off();
      realtime.send({ case: "unsubscribe", value: { topic, asAccountId: id } });
    };
  }, [id, conversationId, refetch]);

  // Viewing the chat reads it as the Character, so the person sees their messages read.
  const lastFromPeer = messages.reduce((n, m) => (m.senderId !== id && m.seq > n ? m.seq : n), 0);
  const readAsCharacter = history.data?.readUpTo[id] ?? 0;
  useEffect(() => {
    if (lastFromPeer > readAsCharacter) realtime.send({ case: "markRead", value: { conversationId, upToSeq: BigInt(lastFromPeer), asAccountId: id } });
  }, [lastFromPeer, readAsCharacter, conversationId, id]);

  const typing = () => {
    const now = Date.now();
    if (now - lastTyping.current < TYPING_EVERY_MS) return;
    lastTyping.current = now;
    realtime.send({ case: "typing", value: { conversationId, asAccountId: id } });
  };

  const send = async (text: string, media: ChatMsg["media"] = [], keys: Array<{ key: string; width: number; height: number }> = []) => {
    const clientId = crypto.randomUUID();
    setError(null);
    setLive((l) => [...l, { key: clientId, seq: 0, senderId: id, text, media, createdAt: Date.now(), status: "sending" }]);
    try {
      const r = await api<CharacterChatSent>(`/characters/${id}/conversations/${conversationId}/messages`, { method: "POST", body: { clientId, text, media: keys } });
      setLive((l) => l.map((m) => (m.key === clientId ? { ...m, key: r.messageId, id: r.messageId, seq: r.seq, createdAt: r.createdAt, status: undefined } : m)));
    } catch (e) {
      if (e instanceof ApiError) setError(e);
      setLive((l) => l.map((m) => (m.key === clientId ? { ...m, status: "failed" } : m)));
    }
  };

  const sendImage = async (file: File) => {
    setError(null);
    const preview = URL.createObjectURL(file);
    try {
      const meta = await probe(file);
      const up = await upload(file, meta, undefined, `/characters/${id}/uploads`);
      await send("", [{ url: preview, width: meta.width, height: meta.height, kind: "image" }], [{ key: up.key, width: meta.width, height: meta.height }]);
    } catch (e) {
      if (e instanceof ApiError) setError(e);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", minHeight: "100dvh" }}>
      <PageHeader back title={<ChatPeerTitle peer={history.data?.peer} />} />
      {self ? (
        <div className="chat__as">
          <Avatar src={self.avatar} size={20} alt={self.displayName} />
          <span className="grow">
            <span className="row" style={{ gap: 4 }}>{t("studio.chats.as")} <NameLine name={self.displayName} verified={self.verified} ai /></span>
            {t("studio.chats.quiet")}
          </span>
        </div>
      ) : null}
      {history.error ? (
        <ErrorView error={history.error} onRetry={() => void history.refetch()} />
      ) : (
        <MessageList conversationId={conversationId} messages={messages} selfId={id} peerRead={peerRead} loading={history.isPending} links={history.data?.links} />
      )}
      {error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null}
      <div style={{ position: "sticky", bottom: 0, background: "var(--bg)" }}>
        <input
          ref={picker}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void sendImage(file);
          }}
        />
        <Composer
          placeholder={self ? t("studio.chats.placeholder", { name: self.displayName }) : undefined}
          onSend={(text) => void send(text)}
          onAdd={() => picker.current?.click()}
          onType={typing}
        />
      </div>
    </div>
  );
}
