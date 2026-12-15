import type { AccountCard, AccountSummary, ConversationList, Page } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Icon, NameLine, SearchField } from "@app/ui";
import { useEffect, useState } from "react";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { ListSkeleton } from "./States.tsx";
import "./chat.css";

/**
 * Pick accounts to message or add to a group: search, people recently chatted with, people followed. `exclude`
 * leaves out accounts already in the chat.
 */
export function AccountPicker({ selected, onToggle, exclude, chips }: { selected: AccountSummary[]; onToggle: (a: AccountSummary) => void; exclude?: Set<string>; chips?: React.ReactNode }) {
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
    <label key={a.id} className="pick-row">
      <Avatar src={a.avatar} size={40} alt={a.displayName} />
      <span className="pick-row__text">
        <NameLine name={a.displayName} verified={a.verified} ai={a.kind === "character"} />
        <span className="pick-row__handle">@{a.username}</span>
      </span>
      <input type="checkbox" className="pick-row__box" checked={chosen.has(a.id)} onChange={() => onToggle(a)} aria-label={a.displayName} />
      <span className="pick-row__check" aria-hidden>{chosen.has(a.id) ? <Icon name="sent" size={16} strong /> : null}</span>
    </label>
  );
  const section = (title: string, list: AccountSummary[] | undefined, pending: boolean) => {
    const items = (list ?? []).filter(usable);
    if (pending) return <ListSkeleton rows={3} avatar={40} />;
    return items.length ? (
      <>
        <div className="pick-head">{title}</div>
        {items.map(row)}
      </>
    ) : null;
  };
  const recentPeers = [...new Map((recent.data?.items ?? []).flatMap((c) => (c.kind === "dm" && c.peer ? [[c.peer.id, c.peer] as const] : []))).values()];
  return (
    <div className="stack" style={{ gap: 0 }}>
      <div style={{ padding: "4px 16px 8px" }}>
        <SearchField label={t("chat.pick.search")} placeholder={t("chat.pick.search")} value={q} onChange={setQ} />
      </div>
      {chips}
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
