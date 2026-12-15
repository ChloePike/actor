import type { ChatSearchHit, ConversationFilter, ConversationList, ConversationSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Dialog, Icon, IconButton, MenuRow, SearchField, Sheet, UnreadBadge } from "@app/ui";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, Outlet, useNavigate, useParams } from "react-router";
import { ConversationRow } from "../components/ChatThread.tsx";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import "../components/chat.css";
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

function InboxList({ filter, emptyTitle, emptyText, active }: { filter: ConversationFilter | null; emptyTitle: "messages.empty.title" | "messages.requests.empty"; emptyText?: "messages.empty.text"; active?: string }) {
  const t = useT();
  const navigate = useNavigate();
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
  if (q.isPending) return <ListSkeleton rows={7} avatar={48} />;
  if (q.error) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  const items = q.data.pages.flatMap((p) => p.items);
  if (!items.length) {
    return (
      <Empty title={emptyTitle} text={emptyText}>
        {filter === "requests" ? null : <Button onClick={() => navigate("/messages/new")}>{t("messages.newChat")}</Button>}
      </Empty>
    );
  }
  return (
    <>
      {items.map((c) => <ConversationRow key={c.conversationId} item={c} to={`/messages/${c.conversationId}`} active={c.conversationId === active} onMenu={filter === "requests" ? undefined : () => setMenu(c)} />)}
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

/**
 * /messages and /messages/:id: the inbox, and the open chat beside it from 700px (boards Messages, Chat). On a phone
 * the inbox or the chat fills the screen.
 */
export default function Messages() {
  const t = useT();
  const navigate = useNavigate();
  const { id } = useParams();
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
    <div className="msgs" data-open={id ? "" : undefined}>
      <section className="msgs__list" aria-label={t("messages.title")}>
        <div className="msgs__head">
          <h1>{t("messages.title")}</h1>
          <IconButton variant="plain" icon="edit" label={t("messages.newChat")} onClick={() => navigate("/messages/new")} />
        </div>
        <div className="msgs__search">
          <SearchField label={t("chat.searchAll")} placeholder={t("chat.searchAll")} value={q} onChange={setQ} />
        </div>
        {term ? null : (
          <div className="msgs__chips" role="group" aria-label={t("messages.filter")}>
            {TABS.map((x, i) => <Chip key={x.label} selected={i === tab} onClick={() => setTab(i)}>{t(x.label)}</Chip>)}
          </div>
        )}
        {term ? (
          <SearchResults q={term} />
        ) : (
          <>
            {requests ? (
              <Link to="/messages/requests" className="msgs__requests">
                <Icon name="people" size={22} />
                <span className="grow">{t("messages.requests")}</span>
                <UnreadBadge count={requests} />
              </Link>
            ) : null}
            <InboxList key={tab} filter={TABS[tab]!.filter} emptyTitle="messages.empty.title" emptyText="messages.empty.text" active={id} />
          </>
        )}
      </section>
      <section className="msgs__pane">
        <Outlet />
      </section>
    </div>
  );
}

/** The chat side with nothing open (desktop only) */
export function NoChatOpen() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <div className="msgs__none">
      <div className="msgs__none-title">{t("messages.none.title")}</div>
      <div className="msgs__none-text">{t("messages.none.text")}</div>
      <Button onClick={() => navigate("/messages/new")}>{t("messages.newChat")}</Button>
    </div>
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
