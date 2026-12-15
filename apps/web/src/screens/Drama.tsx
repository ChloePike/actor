import type { DramaFeedItem, Page, SeriesView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { useState } from "react";
import { useLocation } from "react-router";
import { DramaSections, DramaTabs } from "../components/DramaSections.tsx";
import { DramaFeed, DramaFeedFrame, DramaFeedSkeleton } from "../components/DramaFeed.tsx";
import { SeriesSearchRow } from "../components/Explore.tsx";
import { SeriesGrid, SeriesGridSkeleton } from "../components/Series.tsx";
import { Empty, ErrorView, QueryView } from "../components/States.tsx";
import { useApi, usePaged } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const FEED_PAGE = 6;

export default function Drama() {
  const t = useT();
  // The "caught up" board links here with the theater tab open.
  const initial = (useLocation().state as { tab?: string } | null)?.tab === "shelf" ? 2 : 0;
  const [tab, setTab] = useState(initial);
  const feed = usePaged<DramaFeedItem>(["drama", "feed"], `/drama/feed?limit=${FEED_PAGE}`, tab === 0);
  const shelf = useApi<Page<SeriesView>>(["drama", "shelf"], "/drama/shelf", tab === 2);
  const following = useApi<{ items: SeriesView[] }>(["drama", "following"], "/drama/following", tab === 1);
  const tabs = <DramaTabs active={tab} onChange={setTab} />;

  if (tab === 0) {
    return (
      <DramaFeedFrame header={tabs}>
        {feed.isPending ? (
          <DramaFeedSkeleton />
        ) : feed.error ? (
          <ErrorView error={feed.error} onRetry={() => void feed.refetch()} />
        ) : !feed.items.length ? (
          <Empty icon="shorts" title="drama.empty.feed" />
        ) : (
          <DramaFeed items={feed.items} hasMore={!!feed.hasNextPage} onLoadMore={() => void (feed.isFetchingNextPage || feed.fetchNextPage())} onRefresh={() => void feed.refetch()} />
        )}
      </DramaFeedFrame>
    );
  }

  const q = tab === 1 ? following : shelf;
  return (
    <>
      <PageHeader>{tabs}</PageHeader>
      {tab === 2 ? <DramaSections /> : null}
      <QueryView query={q} skeleton={<SeriesGridSkeleton />} empty={(d) => (d.items.length ? null : <Empty icon="shorts" title={tab === 1 ? "drama.empty.following" : "drama.empty.shelf"} />)}>
        {(d) => (tab === 2 ? d.items.map((s) => <SeriesSearchRow key={s.id} series={s} />) : <SeriesGrid items={d.items} />)}
      </QueryView>
    </>
  );
}
