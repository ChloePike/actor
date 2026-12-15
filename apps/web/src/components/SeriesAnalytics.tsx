import type { SeriesAnalytics as Data } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Points, Skeleton } from "@app/ui";
import { compactNumber } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { ErrorView } from "./States.tsx";

/**
 * Board DramaStats: totals, how many viewers each episode keeps (plays against episode 1), the drop where paid
 * episodes start (`freeEpisodes`, per-episode pricing only) and where the points come from. All time: the counters
 * keep no history per period.
 */
export function SeriesAnalytics({ id, freeEpisodes }: { id: string; freeEpisodes: number | null }) {
  const t = useT();
  const q = useApi<Data>(["studio", "analytics", id], `/drama/series/${id}/analytics`);
  const locale = useLocale();
  if (q.isPending) {
    return (
      <div className="stat-grid" aria-busy>
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={78} />)}
      </div>
    );
  }
  if (q.error || !q.data) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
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
      <div className="stat-grid">
        <div className="stat">
          <div className="stat__label">{t("studio.analytics.views")}</div>
          <div className="stat__value">{compactNumber(d.views, locale)}</div>
        </div>
        <div className="stat">
          <div className="stat__label">{t("studio.analytics.followers")}</div>
          <div className="stat__value">{compactNumber(d.followers, locale)}</div>
        </div>
        <div className="stat">
          <div className="stat__label">{t("studio.analytics.unlockRevenue")}</div>
          <div className="stat__value"><Points value={unlockPoints} size={22} /></div>
          <div className="stat__hint">{t("studio.analytics.payers", { n: d.payers.toLocaleString(locale) })}</div>
        </div>
        <div className="stat">
          <div className="stat__label">{t("studio.analytics.unlocks")}</div>
          <div className="stat__value">{d.unlocks.toLocaleString(locale)}</div>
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
