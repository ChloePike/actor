import type { AccountCard, AccountSummary, ConversationList, Page } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, NameLine, SearchField } from "@app/ui";
import { useEffect, useState } from "react";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { ListSkeleton } from "./States.tsx";

/**
 * Pick accounts to message or add to a group: search, people recently chatted with, people followed. `exclude`
 * leaves out accounts already in the chat.
 */
export function AccountPicker({ selected, onToggle, exclude }: { selected: AccountSummary[]; onToggle: (a: AccountSummary) => void; exclude?: Set<string> }) {
  const t = useT();
  const { me } = useSession();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);
  const found = useApi<{ items: AccountCard[] }>(["search", "accounts", term, "pick"], `/search/accounts?q=${encodeURIComponent(term)}&limit=20`, !!term);
  const recent = useApi<ConversationList>(["conversations", "pick"], "/chat/conversations?limit=20", !term);
  const following = useApi<Page<AccountSummary>>(["following", me?.username, "pick"], `/accounts/u/${me?.username}/following?limit=30`, !term && !!me?.username);
  const chosen = new Set(selected.map((a) => a.id));
  const usable = (a: AccountSummary) => a.id !== me?.id && !exclude?.has(a.id);
  const row = (a: AccountSummary) => (
    <label key={a.id} className="list-row" style={{ cursor: "pointer" }}>
      <Avatar src={a.avatar} size={40} alt={a.displayName} />
      <span className="grow stack" style={{ gap: 0 }}>
        <NameLine name={a.displayName} verified={a.verified} ai={a.kind === "character"} />
        <span className="muted">@{a.username}</span>
      </span>
      <input type="checkbox" checked={chosen.has(a.id)} onChange={() => onToggle(a)} aria-label={a.displayName} />
    </label>
  );
  const section = (title: string, list: AccountSummary[] | undefined, pending: boolean) => {
    const items = (list ?? []).filter(usable);
    if (pending) return <ListSkeleton rows={3} />;
    return items.length ? (
      <>
        <div className="section-head"><h2>{title}</h2></div>
        {items.map(row)}
      </>
    ) : null;
  };
  const recentPeers = [...new Map((recent.data?.items ?? []).flatMap((c) => (c.kind === "dm" && c.peer ? [[c.peer.id, c.peer] as const] : []))).values()];
  return (
    <div className="stack" style={{ gap: 0 }}>
      <div style={{ padding: "0 16px 8px" }}>
        <SearchField label={t("chat.pick.search")} placeholder={t("chat.pick.search")} value={q} onChange={setQ} />
      </div>
      {term ? (
        section(t("chat.pick.results"), found.data?.items, found.isPending)
      ) : (
        <>
          {section(t("chat.pick.recent"), recentPeers, recent.isPending)}
          {section(t("chat.pick.following"), following.data?.items, following.isPending)}
        </>
      )}
    </div>
  );
}
