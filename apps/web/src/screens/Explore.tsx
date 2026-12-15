import type { AccountCard, PostView, RisingCharacterCard, SeriesCard, TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Chip, EmptyState, SearchField, Tabs } from "@app/ui";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { AccountCardRow, SeriesRankRow, TopicRow } from "../components/Explore.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { PostCard, PostSkeleton } from "../components/Post.tsx";
import { PostList } from "../components/PostList.tsx";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const BROWSE = ["explore.tabs.trending", "explore.tabs.characters", "explore.tabs.topics", "explore.tabs.drama"] as const;
const SEARCH = ["explore.searchTabs.top", "explore.searchTabs.people", "explore.searchTabs.characters", "explore.searchTabs.posts"] as const;

export default function Explore() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const [draft, setDraft] = useState(q);
  const [browseTab, setBrowseTab] = useState(0);
  const [searchTab, setSearchTab] = useState(0);
  // q also changes from outside (the right rail search), so the field and the tab follow it.
  useEffect(() => {
    setDraft(q);
    setSearchTab(0);
  }, [q]);
  const search = (next: string) => setParams(next ? { q: next } : {});
  return (
    <>
      <PageHeader>
        <form className="page-section row" onSubmit={(e) => { e.preventDefault(); search(draft.trim()); }}>
          <div className="grow">
            <SearchField placeholder={t("explore.search")} value={draft} onChange={setDraft} />
          </div>
          {q ? <button type="button" className="link-button" onClick={() => { setDraft(""); search(""); }}>{t("common.cancel")}</button> : null}
        </form>
        {q ? <Tabs items={SEARCH.map((k) => t(k))} active={searchTab} onChange={setSearchTab} /> : <Tabs items={BROWSE.map((k) => t(k))} active={browseTab} onChange={setBrowseTab} />}
      </PageHeader>
      {q ? <SearchResults key={q} q={q} tab={searchTab} onTab={setSearchTab} /> : <Browse tab={browseTab} />}
    </>
  );
}

function Browse({ tab }: { tab: number }) {
  if (tab === 1) return <CharacterRankings />;
  if (tab === 2) {
    return (
      <PagedList<TopicView> queryKey={["explore", "topics"]} path="/explore/topics" skeleton={<ListSkeleton avatar={0} />} empty={<Empty icon="search" title="explore.empty.topics" />}>
        {(topic, i) => <TopicRow key={topic.tag} topic={topic} rank={i + 1} />}
      </PagedList>
    );
  }
  if (tab === 3) {
    return (
      <PagedList<SeriesCard> queryKey={["explore", "drama"]} path="/explore/drama" skeleton={<ListSkeleton lines={3} avatar={72} />} empty={<Empty icon="shorts" title="drama.empty.shelf" />}>
        {(s, i) => <SeriesRankRow key={s.id} series={s} rank={i + 1} />}
      </PagedList>
    );
  }
  return <PostList queryKey={["feed", "for-you"]} path="/feed/for-you" emptyTitle="home.empty.title" />;
}

/** Characters tab: rising (follower growth over the last 7 days) or most followed. */
function CharacterRankings() {
  const t = useT();
  const [rising, setRising] = useState(true);
  const skeleton = <ListSkeleton lines={3} />;
  const empty = <Empty icon="people" title="explore.empty.characters" />;
  return (
    <>
      <div className="page-section row" style={{ gap: 8 }}>
        <Chip selected={rising} onClick={() => setRising(true)}>{t("explore.characters.rising")}</Chip>
        <Chip selected={!rising} onClick={() => setRising(false)}>{t("explore.characters.mostFollowed")}</Chip>
      </div>
      {rising ? (
        <PagedList<RisingCharacterCard> key="rising" queryKey={["explore", "characters", "rising"]} path="/explore/characters/rising" skeleton={skeleton} empty={empty}>
          {(a, i) => <AccountCardRow key={a.id} account={a} rank={i + 1} growth={a.growth} />}
        </PagedList>
      ) : (
        <PagedList<AccountCard> key="followers" queryKey={["explore", "characters"]} path="/explore/characters" skeleton={skeleton} empty={empty}>
          {(a, i) => <AccountCardRow key={a.id} account={a} rank={i + 1} />}
        </PagedList>
      )}
    </>
  );
}

const TOP_ACCOUNTS = 3;

function SearchResults({ q, tab, onTab }: { q: string; tab: number; onTab: (i: number) => void }) {
  const t = useT();
  const enc = encodeURIComponent(q);
  const kind = tab === 1 ? "&kind=human" : tab === 2 ? "&kind=character" : "";
  const people = useApi<{ items: AccountCard[] }>(["search", "accounts", q, tab === 0 ? "top" : kind], `/search/accounts?q=${enc}${kind}&limit=${tab === 0 ? TOP_ACCOUNTS : 30}`, tab !== 3);
  const posts = useApi<{ items: PostView[] }>(["search", q], `/search/posts?q=${enc}`, tab === 0 || tab === 3);
  const queries = tab === 0 ? [people, posts] : tab === 3 ? [posts] : [people];
  const noResults = <EmptyState icon="search" title={t("explore.noResultsFor", { q })} text={t("explore.noResultsText")} />;

  if (queries.some((x) => x.isPending)) return tab === 3 ? <PostSkeleton /> : <ListSkeleton />;
  const failed = queries.find((x) => x.error);
  if (failed) return <ErrorView error={failed.error} onRetry={() => void failed.refetch()} />;
  const accounts = tab === 3 ? [] : people.data?.items ?? [];
  const found = tab === 1 || tab === 2 ? [] : posts.data?.items ?? [];
  if (!accounts.length && !found.length) return noResults;
  return (
    <>
      {accounts.length ? (
        <section>
          {tab === 0 ? (
            <div className="section-head">
              <h2>{t("explore.section.accounts")}</h2>
              {accounts.length === TOP_ACCOUNTS ? <button type="button" className="link-button" onClick={() => onTab(1)}>{t("explore.viewAll")}</button> : null}
            </div>
          ) : null}
          {accounts.map((a) => <AccountCardRow key={a.id} account={a} />)}
        </section>
      ) : null}
      {found.length ? (
        <section>
          {tab === 0 ? <div className="section-head"><h2>{t("explore.section.posts")}</h2></div> : null}
          {found.map((p) => <PostCard key={p.id} post={p} />)}
        </section>
      ) : null}
    </>
  );
}
