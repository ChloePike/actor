import type { AccountCard, PostView, RisingCharacterCard, SeriesCard, SeriesView, TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, EmptyState, SearchField, Tabs } from "@app/ui";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { AccountCardRow, SeriesRankRow, SeriesSearchRow, TopicRow } from "../components/Explore.tsx";
import { FeaturedExplore } from "../components/Featured.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { PostCard, PostSkeleton } from "../components/Post.tsx";
import { PostList } from "../components/PostList.tsx";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const BROWSE = ["explore.tabs.trending", "explore.tabs.accounts", "explore.tabs.topics", "explore.tabs.drama"] as const;
const SEARCH = ["explore.searchTabs.top", "explore.searchTabs.people", "explore.searchTabs.characters", "explore.searchTabs.posts", "explore.searchTabs.drama", "explore.searchTabs.topics"] as const;
const TOP = 0;
const PEOPLE = 1;
const CHARACTERS = 2;
const POSTS = 3;
const DRAMA = 4;
const TOPICS = 5;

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
  return (
    <>
      <FeaturedExplore />
      <PostList queryKey={["explore", "posts"]} path="/explore/posts" emptyTitle="explore.empty.trending" />
    </>
  );
}

const RANKINGS = [
  { key: "explore.characters.rising", path: "/explore/characters/rising", growth: true },
  { key: "explore.characters.mostFollowed", path: "/explore/characters", growth: false },
  { key: "explore.people.rising", path: "/explore/people/rising", growth: true },
] as const;

/** Accounts tab: Characters rising (follower growth over the last 7 days) or most followed, and people rising. */
function CharacterRankings() {
  const t = useT();
  const [which, setWhich] = useState(0);
  const r = RANKINGS[which]!;
  return (
    <>
      <div className="page-section row" style={{ gap: 8, flexWrap: "wrap" }}>
        {RANKINGS.map((x, i) => <Chip key={x.path} selected={which === i} onClick={() => setWhich(i)}>{t(x.key)}</Chip>)}
      </div>
      <PagedList<RisingCharacterCard> key={r.path} queryKey={["explore", r.path]} path={r.path} skeleton={<ListSkeleton lines={3} />} empty={<Empty icon="people" title="explore.empty.characters" />}>
        {(a, i) => <AccountCardRow key={a.id} account={a} rank={i + 1} growth={r.growth ? a.growth : undefined} />}
      </PagedList>
    </>
  );
}

const TOP_ACCOUNTS = 3;
const TOP_SERIES = 3;
const TOP_TOPICS = 3;

function SearchResults({ q, tab, onTab }: { q: string; tab: number; onTab: (i: number) => void }) {
  const t = useT();
  const navigate = useNavigate();
  const enc = encodeURIComponent(q);
  const kind = tab === PEOPLE ? "&kind=human" : tab === CHARACTERS ? "&kind=character" : "";
  const wantPeople = tab === TOP || tab === PEOPLE || tab === CHARACTERS;
  const wantPosts = tab === TOP || tab === POSTS;
  const wantSeries = tab === TOP || tab === DRAMA;
  const wantTopics = tab === TOP || tab === TOPICS;
  const topics = useApi<{ items: TopicView[] }>(["search", "topics", q, tab === TOP ? "top" : "all"], `/search/topics?q=${enc}&limit=${tab === TOP ? TOP_TOPICS : 30}`, wantTopics);
  const people = useApi<{ items: AccountCard[] }>(["search", "accounts", q, tab === TOP ? "top" : kind], `/search/accounts?q=${enc}${kind}&limit=${tab === TOP ? TOP_ACCOUNTS : 30}`, wantPeople);
  const posts = useApi<{ items: PostView[] }>(["search", q], `/search/posts?q=${enc}`, wantPosts);
  const series = useApi<{ items: SeriesView[] }>(["search", "series", q, tab === TOP ? "top" : "all"], `/search/series?q=${enc}&limit=${tab === TOP ? TOP_SERIES : 30}`, wantSeries);
  const queries = [...(wantPeople ? [people] : []), ...(wantTopics ? [topics] : []), ...(wantSeries ? [series] : []), ...(wantPosts ? [posts] : [])];

  if (queries.some((x) => x.isPending)) return tab === POSTS ? <PostSkeleton /> : <ListSkeleton avatar={tab === DRAMA ? 72 : tab === TOPICS ? 0 : undefined} />;
  const failed = queries.find((x) => x.error);
  if (failed) return <ErrorView error={failed.error} onRetry={() => void failed.refetch()} />;
  const accounts = wantPeople ? people.data?.items ?? [] : [];
  const shows = wantSeries ? series.data?.items ?? [] : [];
  const found = wantPosts ? posts.data?.items ?? [] : [];
  const tags = wantTopics ? topics.data?.items ?? [] : [];
  if (!accounts.length && !shows.length && !found.length && !tags.length) {
    return (
      <EmptyState icon="search" title={t("explore.noResultsFor", { q })} text={t("explore.noResultsText")}>
        {tab === DRAMA ? <Button variant="secondary" onClick={() => navigate("/drama", { state: { tab: "shelf" } })}>{t("explore.searchDramaBrowse")}</Button> : null}
      </EmptyState>
    );
  }
  const head = (title: "explore.section.accounts" | "explore.section.drama" | "explore.section.posts" | "explore.section.topics", more: number | null) =>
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
      {tags.length ? (
        <section>
          {head("explore.section.topics", tags.length === TOP_TOPICS ? TOPICS : null)}
          {tags.map((x) => <TopicRow key={x.tag} topic={x} />)}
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
