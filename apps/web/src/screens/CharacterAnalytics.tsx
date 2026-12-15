import { ANALYTICS_RANGES, type CharacterAnalytics } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Chip, Skeleton } from "@app/ui";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { Empty, QueryView } from "../components/States.tsx";
import { DailyBars, StatTile } from "../components/Studio.tsx";
import { compactNumber } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const GRID = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 8 } as const;

function AnalyticsSkeleton() {
  return (
    <div className="page-section stack" aria-hidden>
      <div style={GRID}>{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={84} />)}</div>
      <Skeleton height={80} />
      <Skeleton height={80} />
    </div>
  );
}

/** /studio/:id/analytics: followers, engagement, chats, earnings and points spent over 7, 30 or 90 days. */
export function CharacterAnalyticsScreen() {
  const t = useT();
  const id = useParams().id!;
  const [days, setDays] = useState<number>(30);
  const q = useApi<CharacterAnalytics>(["character", id, "analytics", days], `/characters/${id}/analytics?days=${days}`);
  const n = (x: number) => compactNumber(x);
  return (
    <>
      <PageHeader back title={t("character.analytics")} />
      <div className="page-section row" style={{ gap: 8 }}>
        {ANALYTICS_RANGES.map((d) => <Chip key={d} selected={days === d} onClick={() => setDays(d)}>{t("analytics.days", { n: d })}</Chip>)}
      </div>
      <QueryView
        query={q}
        skeleton={<AnalyticsSkeleton />}
        empty={(a) => (a.followers.total || a.engagement.total || a.chats || a.earnings.total || a.pointsSpent ? null : <Empty icon="trend" title="analytics.empty.title" text="analytics.empty.text" />)}
      >
        {(a) => (
          <div className="page-section stack">
            <div style={GRID}>
              <StatTile label={t("analytics.followers")} value={n(a.followers.total)} sub={t("analytics.gained", { n: a.followers.gained })} />
              <StatTile label={t("analytics.engagement")} value={n(a.engagement.total)} sub={t("analytics.engagementSplit", { likes: a.engagement.likes, replies: a.engagement.replies, reposts: a.engagement.reposts })} />
              <StatTile label={t("analytics.chats")} value={n(a.chats)} />
              <StatTile label={t("analytics.earnings")} value={n(a.earnings.total)} sub={t("analytics.earningsSplit", { tips: a.earnings.tips, messages: a.earnings.messages, other: a.earnings.other })} />
              <StatTile label={t("analytics.pointsSpent")} value={n(a.pointsSpent)} />
            </div>
            <span>{t("analytics.followersDaily")}</span>
            <DailyBars label={t("analytics.followersDaily")} values={a.daily.map((d) => d.followers)} />
            <span>{t("analytics.engagementDaily")}</span>
            <DailyBars label={t("analytics.engagementDaily")} values={a.daily.map((d) => d.engagement)} />
            {a.topPosts.length ? (
              <>
                <div className="section-head"><h2>{t("analytics.topPosts")}</h2></div>
                {a.topPosts.map((p) => (
                  <Link key={p.id} to={`/p/${p.id}`} className="list-row">
                    <span className="grow ellipsis">{p.text}</span>
                    <span className="muted" style={{ fontSize: 13 }}>{t("analytics.postStats", { views: n(p.views), likes: n(p.likes) })}</span>
                  </Link>
                ))}
              </>
            ) : null}
          </div>
        )}
      </QueryView>
    </>
  );
}
