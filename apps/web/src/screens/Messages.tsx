import type { ChatSearchHit, ConversationFilter, ConversationList, ConversationSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Dialog, Icon, IconButton, MenuRow, SearchField, Sheet, Tabs } from "@app/ui";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ConversationRow } from "../components/ChatThread.tsx";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { clockTime } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const PAGE = 30;
const TABS: Array<{ filter: ConversationFilter | null; label: "messages.tab.all" | "messages.tab.humans" | "messages.tab.characters" | "messages.tab.groups" }> = [
  { filter: null, label: "messages.tab.all" },
  { filter: "humans", label: "messages.tab.humans" },
  { filter: "characters", label: "messages.tab.characters" },
  { filter: "groups", label: "messages.tab.groups" },
];

/** The inbox, newest first with pinned chats on top; paged by the update time of the last unpinned row. */
function useInbox(filter: ConversationFilter | null) {
  return useInfiniteQuery({
    queryKey: ["conversations", filter],
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) =>
      api<ConversationList>(`/chat/conversations?limit=${PAGE}${filter ? `&filter=${filter}` : ""}${pageParam ? `&before=${pageParam}` : ""}`, { signal }),
    getNextPageParam: (last) => {
      const rest = last.items.filter((i) => !i.pinned);
      return rest.length >= PAGE ? rest.at(-1)!.updatedAt : undefined;
    },
  });
}

function InboxList({ filter, emptyTitle, emptyText }: { filter: ConversationFilter | null; emptyTitle: "messages.empty.title" | "messages.requests.empty"; emptyText?: "messages.empty.text" }) {
  const q = useInbox(filter);
  const [menu, setMenu] = useState<ConversationSummary | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => {
      if (e[0]?.isIntersecting && hasNextPage && !isFetchingNextPage) void fetchNextPage();
    }, { rootMargin: "600px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  if (q.isPending) return <ListSkeleton />;
  if (q.error) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  const items = q.data.pages.flatMap((p) => p.items);
  if (!items.length) return <Empty icon="message" title={emptyTitle} text={emptyText} />;
  return (
    <>
      {items.map((c) => <ConversationRow key={c.conversationId} item={c} to={`/messages/${c.conversationId}`} onMenu={filter === "requests" ? undefined : () => setMenu(c)} />)}
      <div ref={sentinel} />
      {q.isFetchingNextPage ? <ListSkeleton rows={2} /> : null}
      {menu ? <ConversationMenu item={menu} onClose={() => setMenu(null)} /> : null}
    </>
  );
}

/** Pin, mute and delete one chat */
function ConversationMenu({ item, onClose }: { item: ConversationSummary; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const act = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: "PUT" | "DELETE"; body?: unknown }) => api(`/chat/conversations/${item.conversationId}${path}`, { method, body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["conversations"] });
      onClose();
    },
    onError: (e) => setError(e instanceof ApiError ? e : null),
  });
  if (confirm) {
    return (
      <Dialog title={t("chat.deleteChat")} text={t("chat.deleteChatText")} onClose={onClose}>
        <Button onClick={() => act.mutate({ path: "", method: "DELETE" })} disabled={act.isPending}>{t("chat.deleteChat")}</Button>
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
      </Dialog>
    );
  }
  return (
    <Sheet label={t("chat.menu")} onClose={onClose}>
      <MenuRow onClick={() => act.mutate({ path: "/pin", method: "PUT", body: { on: !item.pinned } })}>
        <span className="row"><Icon name="pin" size={20} />{t(item.pinned ? "chat.unpin" : "chat.pin")}</span>
      </MenuRow>
      <MenuRow onClick={() => act.mutate({ path: "/mute", method: "PUT", body: { on: !item.muted } })}>
        <span className="row"><Icon name="eye-off" size={20} />{t(item.muted ? "chat.unmute" : "chat.mute")}</span>
      </MenuRow>
      <MenuRow onClick={() => setConfirm(true)}>
        <span className="row" style={{ color: "var(--unread)" }}><Icon name="delete" size={20} />{t("chat.deleteChat")}</span>
      </MenuRow>
      {error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(error.code === "conflict" ? "chat.pinLimit" : error.messageKey)}</div> : null}
    </Sheet>
  );
}

/** Messages found across the newest chats */
function SearchResults({ q }: { q: string }) {
  const t = useT();
  const hits = useApi<{ items: ChatSearchHit[] }>(["chat", "search", q], `/chat/search?q=${encodeURIComponent(q)}`);
  if (hits.isPending) return <ListSkeleton rows={3} />;
  if (hits.error) return <ErrorView error={hits.error} onRetry={() => void hits.refetch()} />;
  if (!hits.data.items.length) return <Empty icon="search" title="chat.searchEmpty" />;
  return (
    <>
      {hits.data.items.map((h) => (
        <div key={h.conversation.conversationId}>
          <ConversationRow item={h.conversation} to={`/messages/${h.conversation.conversationId}`} />
          {h.messages.map((m) => (
            <Link key={m.id} to={`/messages/${h.conversation.conversationId}`} className="chat-hit">
              <span className="muted">{clockTime(m.createdAt)}</span> <span dir="auto">{m.text}</span>
            </Link>
          ))}
        </div>
      ))}
      <span className="muted page-section">{t("chat.searchScope")}</span>
    </>
  );
}

export default function Messages() {
  const t = useT();
  const navigate = useNavigate();
  const [tab, setTab] = useState(0);
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const head = useApi<ConversationList>(["conversations", "head"], "/chat/conversations?limit=1");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);
  const requests = head.data?.requests ?? 0;
  return (
    <>
      <PageHeader title={t("messages.title")} trailing={<IconButton variant="plain" icon="compose" label={t("chat.new")} onClick={() => navigate("/messages/new")} />}>
        <div style={{ padding: "0 16px 8px" }}>
          <SearchField label={t("chat.searchAll")} placeholder={t("chat.searchAll")} value={q} onChange={setQ} />
        </div>
        {term ? null : <Tabs items={TABS.map((x) => t(x.label))} active={tab} onChange={setTab} />}
      </PageHeader>
      {term ? (
        <SearchResults q={term} />
      ) : (
        <>
          {requests ? (
            <MenuRow onClick={() => navigate("/messages/requests")} trailing={<span className="row" style={{ gap: 6 }}>{requests}<Icon name="back" size={18} className="flip" /></span>}>
              <span className="row"><Icon name="people" size={20} />{t("messages.requests")}</span>
            </MenuRow>
          ) : null}
          <InboxList key={tab} filter={TABS[tab]!.filter} emptyTitle="messages.empty.title" emptyText="messages.empty.text" />
        </>
      )}
    </>
  );
}

/** /messages/requests: chats from accounts the viewer does not follow; opening one offers Accept and Delete. */
export function MessageRequests() {
  const t = useT();
  return (
    <>
      <PageHeader back title={t("messages.requests")} />
      <p className="page-section muted">{t("messages.requests.hint")}</p>
      <InboxList filter="requests" emptyTitle="messages.requests.empty" />
    </>
  );
}
