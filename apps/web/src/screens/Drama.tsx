import type { DramaFeedItem, FollowedSeriesView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { useState } from "react";
import { useLocation } from "react-router";
import { DramaShelf, DramaTabs, WeeklyChart } from "../components/DramaSections.tsx";
import { DramaFeed, DramaFeedFrame, DramaFeedSkeleton } from "../components/DramaFeed.tsx";
import { FollowingList, SeriesGridSkeleton } from "../components/Series.tsx";
import { Empty, ErrorView, QueryView } from "../components/States.tsx";
import { useApi, usePaged } from "../lib/hooks.ts";
import { DRAMA_FEED_PAGE } from "../lib/queries.ts";
import { useRequireAccount } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

const FEED_PAGE = DRAMA_FEED_PAGE;

export default function Drama() {
  // The "caught up" board links here with the theater tab open.
  const initial = (useLocation().state as { tab?: string } | null)?.tab === "shelf" ? 2 : 0;
  const [tab, setTab] = useState(initial);
  const needAccount = useRequireAccount();
  const feed = usePaged<DramaFeedItem>(["drama", "feed"], `/drama/feed?limit=${FEED_PAGE}`, tab === 0);
  const following = useApi<{ items: FollowedSeriesView[] }>(["drama", "following"], "/drama/following", tab === 1);
  const tabs = <DramaTabs active={tab} onChange={(i) => (i !== 1 || needAccount()) && setTab(i)} />;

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

  return (
    <>
      <PageHeader>{tabs}</PageHeader>
      {tab === 2 ? (
        <DramaShelf />
      ) : (
        <QueryView query={following} skeleton={<SeriesGridSkeleton />} empty={(d) => (d.items.length ? null : <Empty icon="shorts" title="drama.empty.following" />)}>
          {(d) => <FollowingList items={d.items} />}
        </QueryView>
      )}
    </>
  );
}

/** /drama/chart: board DramaShelf's "full chart" */
export function DramaChart() {
  const t = useT();
  return (
    <>
      <PageHeader back title={t("drama.chart.title")} />
      <WeeklyChart />
    </>
  );
}
