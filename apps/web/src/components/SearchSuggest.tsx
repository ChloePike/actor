import type { AccountCard, TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Icon, type IconName } from "@app/ui";
import { useState, type ReactNode } from "react";
import { compactNumber } from "../lib/format.ts";
import { useApi, useDebounced } from "../lib/hooks.ts";
import { clearRecentSearches, recentSearches, rememberSearch, type RecentSearch } from "../lib/recent-search.ts";
import { AccountCardRow } from "./Explore.tsx";

const TYPEAHEAD_ACCOUNTS = 3;
const TYPEAHEAD_TOPICS = 3;

/** A suggestion row of boards SearchRecent / SearchTyping: a 40px round icon, the text and an optional second line. */
function Row({ icon, text, sub, onPick }: { icon: IconName; text: string; sub?: string; onPick: () => void }) {
  return (
    // mousedown: picks before the search field loses focus and the suggestions close
    <button type="button" className="search-suggest" onMouseDown={(e) => e.preventDefault()} onClick={onPick}>
      <span className="search-suggest__icon"><Icon name={icon} size={20} /></span>
      <span className="search-suggest__body">
        <span className="ellipsis" dir="auto">{text}</span>
        {sub ? <span className="search-suggest__sub ellipsis">{sub}</span> : null}
      </span>
    </button>
  );
}

/**
 * Shown under the Explore search field while it has focus: the recent searches when it is empty (board SearchRecent),
 * else matching accounts, a "search for x" row, matching topics and earlier searches that start the same (SearchTyping).
 */
export function SearchSuggest({ draft, onQuery, onTopic, onAccount }: { draft: string; onQuery: (q: string) => void; onTopic: (tag: string) => void; onAccount: (username: string) => void }) {
  const t = useT();
  const [recent, setRecent] = useState(recentSearches);
  const term = useDebounced(draft.trim(), 200);
  const enc = encodeURIComponent(term);
  const accounts = useApi<{ items: AccountCard[] }>(["search", "accounts", term, "typeahead"], `/search/accounts?q=${enc}&limit=${TYPEAHEAD_ACCOUNTS}`, !!term);
  const topics = useApi<{ items: TopicView[] }>(["search", "topics", term, "typeahead"], `/search/topics?q=${enc.replace(/^%23/, "")}&limit=${TYPEAHEAD_TOPICS}`, !!term);
  const pick = (item: RecentSearch, go: () => void) => {
    rememberSearch(item);
    go();
  };
  const recentRow = (r: RecentSearch, i: number): ReactNode =>
    r.type === "account" ? (
      <Row key={i} icon="profile" text={r.displayName || r.username} sub={`@${r.username}`} onPick={() => pick(r, () => onAccount(r.username))} />
    ) : r.type === "topic" ? (
      <Row key={i} icon="search" text={`#${r.tag}`} onPick={() => pick(r, () => onTopic(r.tag))} />
    ) : (
      <Row key={i} icon="search" text={r.q} onPick={() => pick(r, () => onQuery(r.q))} />
    );

  if (!draft.trim()) {
    if (!recent.length) return null;
    return (
      <section aria-label={t("explore.recent")}>
        <div className="explore-head">
          <h2>{t("explore.recent")}</h2>
          <button type="button" className="link-button" onMouseDown={(e) => e.preventDefault()} onClick={() => { clearRecentSearches(); setRecent([]); }}>{t("explore.recentClear")}</button>
        </div>
        {recent.map(recentRow)}
      </section>
    );
  }
  const q = draft.trim();
  const earlier = recent.filter((r) => r.type === "query" && r.q !== q && r.q.toLowerCase().startsWith(q.toLowerCase()));
  return (
    <section aria-label={t("explore.suggestions")}>
      {term ? (
        <div onMouseDown={(e) => e.preventDefault()} onClickCapture={(e) => {
          const a = (e.target as HTMLElement).closest("a");
          const username = a?.getAttribute("href")?.match(/^\/u\/([^/]+)$/)?.[1];
          const hit = accounts.data?.items.find((x) => x.username === username);
          if (hit) rememberSearch({ type: "account", username: hit.username, displayName: hit.displayName });
        }}>
          {accounts.data?.items.map((a) => <AccountCardRow key={a.id} account={a} compact />)}
        </div>
      ) : null}
      <Row icon="search" text={q} sub={t("explore.searchFor", { q })} onPick={() => pick({ type: "query", q }, () => onQuery(q))} />
      {term ? topics.data?.items.map((x) => (
        <Row key={x.tag} icon="search" text={`#${x.tag}`} sub={t("explore.topicPosts", { n: compactNumber(x.posts) })} onPick={() => pick({ type: "topic", tag: x.tag }, () => onTopic(x.tag))} />
      )) : null}
      {earlier.map(recentRow)}
    </section>
  );
}
