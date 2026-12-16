import { ACCOUNT_SEARCH_FILTERS, GROWTH_PERIODS, type AccountCard, type AccountSearchFilter, type EpisodeSearchHit, type GrowthPeriod, type Page, type PostView, type RisingCharacterCard, type SeriesCard, type SeriesView, type TopicView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, EmptyState, NameLine, SearchField, Skeleton, Tabs } from "@app/ui";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { FollowButton } from "../components/AccountRow.tsx";
import { PostGrid } from "../components/ProfileParts.tsx";
import { AccountCardRow, SeriesRankRow, TopicRow } from "../components/Explore.tsx";
import { SeriesListRow } from "../components/Series.tsx";
import { FeaturedExplore } from "../components/Featured.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { PostCard, PostSkeleton } from "../components/Post.tsx";
import { PostList } from "../components/PostList.tsx";
import { SearchSuggest } from "../components/SearchSuggest.tsx";
import { rememberSearch } from "../lib/recent-search.ts";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import { compactNumber } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const CHIPS = ["explore.chips.forYou", "explore.tabs.characters", "explore.tabs.topics", "explore.tabs.drama", "explore.chips.nearby"] as const;
const NEARBY = 4;
const TRENDING = ["explore.searchTabs.posts", "explore.tabs.characters", "explore.tabs.topics", "explore.tabs.drama"] as const;
const SEARCH = ["explore.searchTabs.top", "explore.searchTabs.people", "explore.searchTabs.characters", "explore.searchTabs.posts", "explore.searchTabs.drama", "explore.searchTabs.topics"] as const;
const TOP = 0;
const PEOPLE = 1;
const CHARACTERS = 2;
const POSTS = 3;
const DRAMA = 4;
const TOPICS = 5;

/** Boards Explore, Trending (?view=trending) and Search*: browsing by chips, the full rankings, and search results. */
export default function Explore() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const trending = params.get("view") === "trending";
  const navigate = useNavigate();
  const [draft, setDraft] = useState(q);
  const [focused, setFocused] = useState(false);
  const [chip, setChip] = useState(0);
  const [trendTab, setTrendTab] = useState(0);
  const [searchTab, setSearchTab] = useState(0);
  // q also changes from outside (the right rail search), so the field and the tab follow it.
  useEffect(() => {
    setDraft(q);
    setSearchTab(0);
  }, [q]);
  const search = (next: string) => {
    if (next) rememberSearch({ type: "query", q: next });
    setFocused(false);
    (document.activeElement as HTMLElement | null)?.blur();
    setParams(next ? { q: next } : {});
  };
  // Boards SearchRecent / SearchTyping: suggestions while the field has focus and holds something other than the search shown
  const suggesting = focused && draft.trim() !== q;
  if (trending && !q) {
    return (
      <>
        <PageHeader back title={t("explore.trendingTitle")} subtitle={t("explore.trendingHint")}>
          <Tabs items={TRENDING.map((k) => t(k))} active={trendTab} onChange={setTrendTab} />
        </PageHeader>
        {trendTab === 1 ? <RisingByPeriod /> : <Ranking which={trendTab} />}
      </>
    );
  }
  return (
    <>
      <PageHeader>
        <form className="explore-search" onSubmit={(e) => { e.preventDefault(); search(draft.trim()); }} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
          <div className="grow">
            <SearchField placeholder={t("explore.searchPlaceholder")} value={draft} onChange={setDraft} />
          </div>
          {q || focused ? <button type="button" className="link-button explore-search__cancel" onMouseDown={(e) => e.preventDefault()} onClick={() => { setDraft(""); search(""); }}>{t("common.cancel")}</button> : null}
        </form>
        {q && !suggesting ? <Tabs items={SEARCH.map((k) => t(k))} active={searchTab} onChange={setSearchTab} /> : null}
      </PageHeader>
      {suggesting ? (
        <SearchSuggest
          draft={draft}
          onQuery={(next) => { setDraft(next); search(next); }}
          onTopic={(tag) => navigate(`/t/${encodeURIComponent(tag)}`)}
          onAccount={(username) => navigate(`/u/${username}`)}
        />
      ) : q ? (
        <SearchResults key={q} q={q} tab={searchTab} onTab={setSearchTab} />
      ) : (
        <>
          <div className="explore-chips" role="tablist" aria-label={t("nav.explore")}>
            {CHIPS.map((k, i) => <Chip key={k} role="tab" aria-selected={chip === i} selected={chip === i} onClick={() => setChip(i)}>{t(k)}</Chip>)}
          </div>
          {chip === 0 ? <ForYou onMore={() => setChip(1)} /> : chip === NEARBY ? <Nearby /> : <Ranking which={chip} />}
        </>
      )}
    </>
  );
}

function SectionHead({ title, more }: { title: MessageKey; more?: { label: MessageKey; to?: string; onClick?: () => void } }) {
  const t = useT();
  return (
    <div className="explore-head">
      <h2>{t(title)}</h2>
      {more ? (more.to ? <Link to={more.to}>{t(more.label)}</Link> : <button type="button" className="link-button" onClick={more.onClick}>{t(more.label)}</button>) : null}
    </div>
  );
}

/** "For you": staff picks, the top trending topics, Characters worth following, then a grid of trending posts. */
function ForYou({ onMore }: { onMore: () => void }) {
  const t = useT();
  const topics = useApi<Page<TopicView>>(["explore", "topics", "top3"], "/explore/topics?limit=3");
  const chars = useApi<Page<RisingCharacterCard>>(["explore", "characters", "cards"], "/explore/characters/rising?limit=8&rings=1");
  if (topics.isPending || chars.isPending) return <ForYouSkeleton />;
  return (
    <>
      <FeaturedExplore />
      {topics.data?.items.length ? (
        <section>
          <SectionHead title="explore.trendingTitle" more={{ label: "explore.viewAll", to: "/explore?view=trending" }} />
          {topics.data.items.map((x, i) => <TopicRow key={x.tag} topic={x} rank={i + 1} kind />)}
        </section>
      ) : null}
      {chars.data?.items.length ? (
        <section>
          <SectionHead title="explore.charactersToFollow" more={{ label: "explore.more", onClick: onMore }} />
          <div className="char-cards">
            {chars.data.items.map((a) => (
              <div key={a.id} className="char-card">
                {a.stories ? (
                  <Link to={`/stories/${a.username}`} aria-label={t("stories.open", { name: a.displayName })}>
                    <Avatar src={a.avatar} size={62} stories={a.stories.total} unseen={a.stories.unseen} />
                  </Link>
                ) : null}
                <Link to={`/u/${a.username}`} className="char-card__who">
                  {a.stories ? null : <Avatar src={a.avatar} size={62} alt="" />}
                  <NameLine name={a.displayName} verified={a.verified} ai={a.kind === "character"} />
                </Link>
                <div className="char-card__bio" dir="auto">{a.bio}</div>
                {a.following !== null ? <FollowButton accountId={a.id} initial={a.following ? "following" : "none"} /> : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}
      <SectionHead title="explore.discover" />
      <PostGrid queryKey={["explore", "posts"]} path="/explore/posts" />
    </>
  );
}

/** Board SkExplore: topic rows, Character cards, then the post grid */
function ForYouSkeleton() {
  const head = <div className="explore-skel__head"><Skeleton width={90} height={16} /></div>;
  return (
    <div aria-hidden>
      {head}
      {["60%", "80%", "50%"].map((w) => (
        <div key={w} className="explore-skel__topic"><Skeleton width={w} height={12} /><Skeleton width="30%" height={10} /></div>
      ))}
      {head}
      <div className="char-cards" style={{ overflow: "hidden" }}>
        {Array.from({ length: 5 }, (_, i) => (
          <span key={i} className="char-card" style={{ height: 196, gap: 12 }}>
            <Skeleton circle height={62} />
            <Skeleton width={80} height={12} />
            <Skeleton width={100} height={10} />
            <span className="rail-skel__btn" style={{ width: "100%" }} />
          </span>
        ))}
      </div>
      {head}
      <div className="post-grid">{Array.from({ length: 6 }, (_, i) => <span key={i} className="post-tile" />)}</div>
    </div>
  );
}

/** One ranking list: 0 posts, 1 Characters, 2 topics, 3 drama. */
function Ranking({ which }: { which: number }) {
  if (which === 1) return <CharacterRankings />;
  if (which === 2) {
    return (
      <PagedList<TopicView> queryKey={["explore", "topics"]} path="/explore/topics" skeleton={<ListSkeleton avatar={0} />} empty={<Empty icon="search" title="explore.empty.topics" />}>
        {(topic, i) => <TopicRow key={topic.tag} topic={topic} rank={i + 1} />}
      </PagedList>
    );
  }
  if (which === 3) {
    return (
      <PagedList<SeriesCard> queryKey={["explore", "drama"]} path="/explore/drama" skeleton={<ListSkeleton lines={3} avatar={72} />} empty={<Empty icon="shorts" title="drama.empty.shelf" />}>
        {(s, i) => <SeriesRankRow key={s.id} series={s} rank={i + 1} />}
      </PagedList>
    );
  }
  return <PostList queryKey={["explore", "posts", "list"]} path="/explore/posts" emptyTitle="explore.empty.trending" />;
}

/** Trending "Character" tab (board Trending): rising Characters today, this week or this month */
function RisingByPeriod() {
  const t = useT();
  const [period, setPeriod] = useState<GrowthPeriod>("day");
  const path = `/explore/characters/rising?period=${period}`;
  return (
    <>
      <div className="explore-chips explore-chips--period">
        {GROWTH_PERIODS.map((p) => <Chip key={p} selected={period === p} onClick={() => setPeriod(p)}>{t(`explore.period.${p}`)}</Chip>)}
      </div>
      <PagedList<RisingCharacterCard> key={path} queryKey={["explore", path]} path={path} skeleton={<ListSkeleton rows={8} avatar={0} button rank />} empty={<Empty icon="people" title="explore.empty.characters" />}>
        {(a, i) => <AccountCardRow key={a.id} account={a} rank={i + 1} growth={a.growth} period={period} />}
      </PagedList>
    </>
  );
}

type Spot = { lat: number; lng: number } | "asking" | "denied" | "unsupported";

/**
 * Explore "Nearby": asks the browser for the position each time the chip opens and lists public posts with a place
 * picked close to it. The position stays in this component (rounded to about a kilometre) and is never stored.
 */
function Nearby() {
  const t = useT();
  const [spot, setSpot] = useState<Spot>("asking");
  const locate = () => {
    if (!navigator.geolocation) return setSpot("unsupported");
    setSpot("asking");
    navigator.geolocation.getCurrentPosition(
      (p) => setSpot({ lat: Math.round(p.coords.latitude * 100) / 100, lng: Math.round(p.coords.longitude * 100) / 100 }),
      () => setSpot("denied"),
      { maximumAge: 600_000, timeout: 15_000 },
    );
  };
  useEffect(locate, []);
  if (spot === "asking") return <div className="post-grid" aria-hidden>{Array.from({ length: 6 }, (_, i) => <span key={i} className="post-tile" />)}</div>;
  if (typeof spot === "string") {
    return (
      <Empty icon="location" title="explore.nearby.off.title" text={spot === "denied" ? "explore.nearby.off.text" : "explore.nearby.unsupported"}>
        {spot === "denied" ? <Button variant="secondary" onClick={locate}>{t("explore.nearby.retry")}</Button> : null}
      </Empty>
    );
  }
  const path = `/explore/nearby?lat=${spot.lat}&lng=${spot.lng}`;
  return <PostGrid key={path} queryKey={["explore", "nearby", spot.lat, spot.lng]} path={path} empty={{ title: "explore.nearby.empty.title", text: "explore.nearby.empty.text" }} />;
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
      <div className="explore-chips" style={{ paddingTop: 12, paddingBottom: 4 }}>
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
  const [filter, setFilter] = useState<AccountSearchFilter | null>(null);
  const enc = encodeURIComponent(q);
  const kind = tab === PEOPLE ? "&kind=human" : tab === CHARACTERS ? `&kind=character${filter ? `&filter=${filter}` : ""}` : "";
  const wantPeople = tab === TOP || tab === PEOPLE || tab === CHARACTERS;
  const wantPosts = tab === TOP || tab === POSTS;
  const wantSeries = tab === TOP || tab === DRAMA;
  const wantTopics = tab === TOP || tab === TOPICS;
  const topics = useApi<{ items: TopicView[] }>(["search", "topics", q, tab === TOP ? "top" : "all"], `/search/topics?q=${enc}&limit=${tab === TOP ? TOP_TOPICS : 30}`, wantTopics);
  const people = useApi<{ items: AccountCard[] }>(["search", "accounts", q, tab === TOP ? "top" : kind], `/search/accounts?q=${enc}${kind}&limit=${tab === TOP ? TOP_ACCOUNTS : 30}`, wantPeople);
  const posts = useApi<{ items: PostView[] }>(["search", q], `/search/posts?q=${enc}`, wantPosts);
  const series = useApi<{ items: SeriesView[] }>(["search", "series", q, tab === TOP ? "top" : "all"], `/search/series?q=${enc}&limit=${tab === TOP ? TOP_SERIES : 30}`, wantSeries);
  const episodes = useApi<{ items: EpisodeSearchHit[] }>(["search", "episodes", q], `/search/episodes?q=${enc}&limit=5`, tab === DRAMA);
  const queries = [...(wantPeople ? [people] : []), ...(wantTopics ? [topics] : []), ...(wantSeries ? [series] : []), ...(tab === DRAMA ? [episodes] : []), ...(wantPosts ? [posts] : [])];

  // Board SearchCharacters: filter chips above the Character results
  const chips =
    tab === CHARACTERS ? (
      <div className="explore-chips explore-chips--period" role="group" aria-label={t("explore.searchTabs.characters")}>
        <Chip selected={!filter} onClick={() => setFilter(null)}>{t("explore.filter.all")}</Chip>
        {ACCOUNT_SEARCH_FILTERS.map((f) => <Chip key={f} selected={filter === f} onClick={() => setFilter(f)}>{t(`explore.filter.${f}`)}</Chip>)}
      </div>
    ) : null;
  if (queries.some((x) => x.isPending)) {
    if (tab === POSTS) return <>{chips}<PostSkeleton /></>;
    if (tab !== TOP) return <>{chips}<ListSkeleton avatar={tab === DRAMA ? 72 : tab === TOPICS ? 0 : 40} button={tab === PEOPLE || tab === CHARACTERS} /></>;
    // Board SkSearch: two accounts, then posts
    const head = <div className="explore-skel__head"><Skeleton width={90} height={16} /></div>;
    return (
      <div aria-hidden>
        {head}
        <ListSkeleton rows={2} avatar={40} button />
        <div className="explore-sep" />
        {head}
        <PostSkeleton />
      </div>
    );
  }
  const failed = queries.find((x) => x.error);
  if (failed) return <>{chips}<ErrorView error={failed.error} onRetry={() => void failed.refetch()} /></>;
  const accounts = wantPeople ? people.data?.items ?? [] : [];
  const shows = wantSeries ? series.data?.items ?? [] : [];
  const found = wantPosts ? posts.data?.items ?? [] : [];
  const tags = wantTopics ? topics.data?.items ?? [] : [];
  const scenes = tab === DRAMA ? episodes.data?.items ?? [] : [];
  if (!accounts.length && !shows.length && !found.length && !tags.length && !scenes.length) {
    return (
      <>
      {chips}
      <EmptyState
        icon="search"
        title={tab === DRAMA ? t("explore.noResultsDrama") : t("explore.noResultsFor", { q })}
        text={tab === DRAMA ? t("explore.noResultsDramaText") : t("explore.noResultsText")}
      >
        {tab === DRAMA ? <Button variant="secondary" onClick={() => navigate("/drama", { state: { tab: "shelf" } })}>{t("explore.searchDramaBrowse")}</Button> : null}
      </EmptyState>
      </>
    );
  }
  const head = (title: "explore.section.accounts" | "explore.section.drama" | "explore.section.posts" | "explore.section.topics", more: number | null) =>
    tab === TOP ? (
      <SectionHead title={title} more={more !== null ? { label: "explore.viewAll", onClick: () => onTab(more) } : undefined} />
    ) : null;
  return (
    <>
      {chips}
      {accounts.length ? (
        <section>
          {head("explore.section.accounts", accounts.length === TOP_ACCOUNTS ? PEOPLE : null)}
          {accounts.map((a) => <AccountCardRow key={a.id} account={a} compact />)}
          {tab === TOP ? <div className="explore-sep" /> : null}
        </section>
      ) : null}
      {tags.length ? (
        <section>
          {head("explore.section.topics", tags.length === TOP_TOPICS ? TOPICS : null)}
          {tags.map((x) => <TopicRow key={x.tag} topic={x} />)}
          {tab === TOP ? <div className="explore-sep" /> : null}
        </section>
      ) : null}
      {shows.length ? (
        <section>
          {head("explore.section.drama", shows.length === TOP_SERIES ? DRAMA : null)}
          {shows.map((s) => <SeriesListRow key={s.id} series={s} />)}
          {tab === TOP ? <div className="explore-sep" /> : null}
        </section>
      ) : null}
      {scenes.length ? (
        <section>
          <div className="section-head"><h2>{t("explore.section.episodes", { q })}</h2></div>
          {scenes.map((e) => (
            <div key={e.id} className="series-row">
              <Link to={`/s/${e.series.id}/e/${e.idx}`} className="series-row__link">
                <span className="series-card__cover series-row__cover" role="img" aria-label={e.title} style={{ backgroundImage: e.poster ?? e.series.cover ? `url("${e.poster ?? e.series.cover}")` : undefined }} />
                <span className="series-row__body">
                  <span className="series-row__title" dir="auto">{t("explore.episodeHit", { title: e.series.title, n: e.idx })}</span>
                  <span className="series-row__lead" dir="auto">{e.title}</span>
                  <span className="series-row__facts">{[e.free ? t("drama.free") : null, t("drama.plays", { n: compactNumber(e.views) })].filter(Boolean).join(" · ")}</span>
                </span>
              </Link>
              <Button size="sm" variant="secondary" onClick={() => navigate(`/s/${e.series.id}/e/${e.idx}`)}>{t("explore.play")}</Button>
            </div>
          ))}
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
