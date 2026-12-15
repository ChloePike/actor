import { SERIES_STATS_PERIODS, type SeriesAnalytics as Data, type SeriesStatsPeriod } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Points, Skeleton, Tabs } from "@app/ui";
import { useState } from "react";
import { compactNumber } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { ErrorView } from "./States.tsx";

/**
 * Board DramaStats: plays, followers, unlock revenue and the completion rate for 7 days, 30 days or all time, each
 * against the period before; how many viewers each episode keeps (plays against episode 1, all time), the drop where
 * paid episodes start (`freeEpisodes`, per-episode pricing only) and where the points come from.
 */
export function SeriesAnalytics({ id, freeEpisodes }: { id: string; freeEpisodes: number | null }) {
  const t = useT();
  const [period, setPeriod] = useState<SeriesStatsPeriod>("7d");
  const q = useApi<Data>(["studio", "analytics", id, period], `/drama/series/${id}/analytics?period=${period}`);
  const locale = useLocale();
  const tabs = <Tabs items={SERIES_STATS_PERIODS.map((p) => t(`studio.analytics.period.${p}`))} active={SERIES_STATS_PERIODS.indexOf(period)} onChange={(i) => setPeriod(SERIES_STATS_PERIODS[i]!)} />;
  if (q.isPending) {
    return (
      <>
        {tabs}
        <div className="stat-grid" aria-busy>
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={78} />)}
        </div>
      </>
    );
  }
  if (q.error || !q.data) return <>{tabs}<ErrorView error={q.error} onRetry={() => void q.refetch()} /></>;
  const d = q.data;
  const p = d.previous;
  const signed = (n: number) => `${n > 0 ? "+" : ""}${n.toLocaleString(locale)}`;
  const viewsDelta = p && p.views > 0 ? t("studio.analytics.change", { n: signed(Math.round(((d.views - p.views) / p.views) * 100)) }) : null;
  const completionDelta = p && p.completion !== null && d.completion !== null ? t(`studio.analytics.completionChange.${period === "7d" ? "week" : "month"}`, { n: signed(Math.round((d.completion - p.completion) * 100)) }) : null;
  const unlockPoints = d.revenue.episodes + d.revenue.wholeSeries;
  const eps = d.episodes;
  // The first paid episode and the one before it, both published, both with a retention figure
  const paid = freeEpisodes === null ? undefined : eps.find((e) => e.idx === freeEpisodes + 1);
  const before = freeEpisodes === null ? undefined : eps.find((e) => e.idx === freeEpisodes);
  const drop = paid?.retention != null && before?.retention != null ? Math.round((before.retention - paid.retention) * 100) : 0;
  const sources: Array<[string, number]> = [
    [t("studio.analytics.fromEpisodes"), d.revenue.episodes],
    [t("studio.analytics.fromSeries"), d.revenue.wholeSeries],
    [t("studio.analytics.fromTips"), d.revenue.tips],
  ];
  return (
    <>
      {tabs}
      <div className="stat-grid">
        <div className="stat">
          <div className="stat__label">{t("studio.analytics.views")}</div>
          <div className="stat__value">{compactNumber(d.views, locale)}</div>
          {viewsDelta ? <div className="stat__hint">{viewsDelta}</div> : null}
        </div>
        <div className="stat">
          <div className="stat__label">{t("studio.analytics.followers")}</div>
          <div className="stat__value">{compactNumber(d.followers, locale)}</div>
          {d.previous ? <div className="stat__hint">{signed(d.newFollowers)}</div> : null}
        </div>
        <div className="stat">
          <div className="stat__label">{t("studio.analytics.unlockRevenue")}</div>
          <div className="stat__value"><Points value={unlockPoints} size={22} /></div>
          <div className="stat__hint">{t("studio.analytics.payers", { n: d.payers.toLocaleString(locale) })}</div>
        </div>
        <div className="stat">
          <div className="stat__label">{t("studio.analytics.completion")}</div>
          <div className="stat__value">{d.completion === null ? "-" : `${Math.round(d.completion * 100)}%`}</div>
          {completionDelta ? <div className="stat__hint">{completionDelta}</div> : null}
        </div>
      </div>
      {eps.length ? (
        <>
          <div className="stats-label">{t("studio.analytics.retentionChart")}</div>
          <div className="retention" role="img" aria-label={eps.map((e) => `${t("studio.analytics.ep", { n: e.idx })} ${e.retention === null ? "-" : `${Math.round(e.retention * 100)}%`}`).join(", ")}>
            {eps.map((e, i) => (
              <span key={e.idx} className={`retention__bar${i === eps.length - 1 ? " retention__bar--last" : ""}`} style={{ height: `${Math.max((e.retention ?? 0) * 100, 2)}%` }} />
            ))}
          </div>
          <div className="retention__axis" aria-hidden>{eps.map((e) => <span key={e.idx}>{e.idx}</span>)}</div>
        </>
      ) : null}
      {paid && drop > 0 ? <p className="price-note">{t("studio.analytics.paidDrop", { n: paid.idx, points: drop, a: paid.idx, b: paid.idx + 1 })}</p> : null}
      <div className="stats-label">{t("studio.analytics.sources")}</div>
      {sources.map(([label, v]) => (
        <div key={label} className="stats-source">
          <span className="muted">{label}</span>
          <Points value={v} />
        </div>
      ))}
    </>
  );
}
