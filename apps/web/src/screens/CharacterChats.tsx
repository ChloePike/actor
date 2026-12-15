import type { CharacterChatSent, CharacterSettings, ChatHistory, ConversationSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Composer, NameLine } from "@app/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useParams } from "react-router";
import { ChatPeerTitle, ConversationRow, MessageList, mergeMessages, type ChatMsg } from "../components/ChatThread.tsx";
import { Empty, ErrorView, ListSkeleton, QueryView } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/**
 * The Character's chats arrive on the Character's own realtime channel, not the owner's, so an open takeover chat
 * polls its history instead. Only while the page is visible (TanStack Query's default).
 */
const POLL_MS = 5000;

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

/** /studio/:id/chats/:conversationId: one chat, written as the Character (owner takeover). */
export function CharacterChat() {
  const t = useT();
  const { id = "", conversationId = "" } = useParams();
  const character = useApi<CharacterSettings>(["character", id], `/characters/${id}`);
  const history = useQuery({
    queryKey: ["character", id, "chat", conversationId],
    queryFn: ({ signal }) => api<ChatHistory>(`/characters/${id}/conversations/${conversationId}/messages`, { signal }),
    refetchInterval: POLL_MS,
  });
  const [sent, setSent] = useState<ChatMsg[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const messages = useMemo(() => mergeMessages(history.data, sent), [history.data, sent]);
  const peerRead = Math.max(0, ...Object.entries(history.data?.readUpTo ?? {}).filter(([k]) => k !== id).map(([, v]) => v));
  const self = character.data?.account;

  const send = async (text: string) => {
    const clientId = crypto.randomUUID();
    setError(null);
    setSent((l) => [...l, { key: clientId, seq: 0, senderId: id, text, createdAt: Date.now(), status: "sending" }]);
    try {
      const r = await api<CharacterChatSent>(`/characters/${id}/conversations/${conversationId}/messages`, { method: "POST", body: { clientId, text } });
      setSent((l) => l.map((m) => (m.key === clientId ? { ...m, key: r.messageId, id: r.messageId, seq: r.seq, createdAt: r.createdAt, status: undefined } : m)));
    } catch (e) {
      if (e instanceof ApiError) setError(e);
      setSent((l) => l.map((m) => (m.key === clientId ? { ...m, status: "failed" } : m)));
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
        <MessageList conversationId={conversationId} messages={messages} selfId={id} peerRead={peerRead} loading={history.isPending} />
      )}
      {error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null}
      <div style={{ position: "sticky", bottom: 0, background: "var(--bg)" }}>
        <Composer placeholder={self ? t("studio.chats.placeholder", { name: self.displayName }) : undefined} onSend={(text) => void send(text)} />
      </div>
    </div>
  );
}
