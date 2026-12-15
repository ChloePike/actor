import type { AccountCard, PostView, RisingCharacterCard, SeriesCard, SeriesView, TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, EmptyState, SearchField, Tabs } from "@app/ui";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { AccountCardRow, SeriesRankRow, SeriesSearchRow, TopicRow } from "../components/Explore.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { PostCard, PostSkeleton } from "../components/Post.tsx";
import { PostList } from "../components/PostList.tsx";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const BROWSE = ["explore.tabs.trending", "explore.tabs.characters", "explore.tabs.topics", "explore.tabs.drama"] as const;
const SEARCH = ["explore.searchTabs.top", "explore.searchTabs.people", "explore.searchTabs.characters", "explore.searchTabs.posts", "explore.searchTabs.drama"] as const;
const TOP = 0;
const PEOPLE = 1;
const CHARACTERS = 2;
const POSTS = 3;
const DRAMA = 4;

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
const TOP_SERIES = 3;

function SearchResults({ q, tab, onTab }: { q: string; tab: number; onTab: (i: number) => void }) {
  const t = useT();
  const navigate = useNavigate();
  const enc = encodeURIComponent(q);
  const kind = tab === PEOPLE ? "&kind=human" : tab === CHARACTERS ? "&kind=character" : "";
  const wantPeople = tab === TOP || tab === PEOPLE || tab === CHARACTERS;
  const wantPosts = tab === TOP || tab === POSTS;
  const wantSeries = tab === TOP || tab === DRAMA;
  const people = useApi<{ items: AccountCard[] }>(["search", "accounts", q, tab === TOP ? "top" : kind], `/search/accounts?q=${enc}${kind}&limit=${tab === TOP ? TOP_ACCOUNTS : 30}`, wantPeople);
  const posts = useApi<{ items: PostView[] }>(["search", q], `/search/posts?q=${enc}`, wantPosts);
  const series = useApi<{ items: SeriesView[] }>(["search", "series", q, tab === TOP ? "top" : "all"], `/search/series?q=${enc}&limit=${tab === TOP ? TOP_SERIES : 30}`, wantSeries);
  const queries = [...(wantPeople ? [people] : []), ...(wantSeries ? [series] : []), ...(wantPosts ? [posts] : [])];

  if (queries.some((x) => x.isPending)) return tab === POSTS ? <PostSkeleton /> : <ListSkeleton avatar={tab === DRAMA ? 72 : undefined} />;
  const failed = queries.find((x) => x.error);
  if (failed) return <ErrorView error={failed.error} onRetry={() => void failed.refetch()} />;
  const accounts = wantPeople ? people.data?.items ?? [] : [];
  const shows = wantSeries ? series.data?.items ?? [] : [];
  const found = wantPosts ? posts.data?.items ?? [] : [];
  if (!accounts.length && !shows.length && !found.length) {
    return (
      <EmptyState icon="search" title={t("explore.noResultsFor", { q })} text={t("explore.noResultsText")}>
        {tab === DRAMA ? <Button variant="secondary" onClick={() => navigate("/drama", { state: { tab: "shelf" } })}>{t("explore.searchDramaBrowse")}</Button> : null}
      </EmptyState>
    );
  }
  const head = (title: "explore.section.accounts" | "explore.section.drama" | "explore.section.posts", more: number | null) =>
    tab === TOP ? (
      <div className="section-head">
        <h2>{t(title)}</h2>
        {more !== null ? <button type="button" className="link-button" onClick={() => onTab(more)}>{t("explore.viewAll")}</button> : null}
      </div>
    ) : null;
  return (
    <>
      {accounts.length ? (
        <section>
          {head("explore.section.accounts", accounts.length === TOP_ACCOUNTS ? PEOPLE : null)}
          {accounts.map((a) => <AccountCardRow key={a.id} account={a} />)}
        </section>
      ) : null}
      {shows.length ? (
        <section>
          {head("explore.section.drama", shows.length === TOP_SERIES ? DRAMA : null)}
          {shows.map((s) => <SeriesSearchRow key={s.id} series={s} />)}
        </section>
      ) : null}
      {found.length ? (
        <section>
          {head("explore.section.posts", null)}
          {found.map((p) => <PostCard key={p.id} post={p} />)}
        </section>
      ) : null}
    </>
  );
}
