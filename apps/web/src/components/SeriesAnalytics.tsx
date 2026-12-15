import type { SeriesAnalytics as Data } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Skeleton } from "@app/ui";
import { useApi } from "../lib/hooks.ts";
import { ErrorView } from "./States.tsx";

/** Creator analytics on the studio series page: totals, then per-episode views, retention against episode 1 and points. */
export function SeriesAnalytics({ id }: { id: string }) {
  const t = useT();
  const q = useApi<Data>(["studio", "analytics", id], `/drama/series/${id}/analytics`);
  const locale = useLocale();
  const n = (v: number) => v.toLocaleString(locale);
  const pct = (v: number | null) => (v === null ? "-" : `${Math.round(v * 100)}%`);
  return (
    <section>
      <div className="page-section"><strong>{t("studio.analytics.heading")}</strong></div>
      {q.isPending ? (
        <div className="stat-grid" aria-busy>{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={56} />)}</div>
      ) : q.error || !q.data ? (
        <ErrorView error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <div className="stat-grid">
            <Cell label={t("studio.analytics.views")} value={n(q.data.views)} />
            <Cell label={t("studio.analytics.followers")} value={n(q.data.followers)} />
            <Cell label={t("studio.analytics.unlocks")} value={n(q.data.unlocks)} />
            <Cell label={t("studio.analytics.revenue")} value={t("studio.analytics.points", { n: n(q.data.revenue.episodes + q.data.revenue.wholeSeries + q.data.revenue.tips) })} />
          </div>
          <p className="muted page-section" style={{ fontSize: 13, paddingTop: 0 }}>
            {t("studio.analytics.revenueSplit", { episodes: n(q.data.revenue.episodes), series: n(q.data.revenue.wholeSeries), tips: n(q.data.revenue.tips) })}
          </p>
          {q.data.episodes.length ? (
            <div className="page-section" style={{ overflowX: "auto" }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t("studio.analytics.episode")}</th>
                    <th>{t("studio.analytics.views")}</th>
                    <th>{t("studio.analytics.retention")}</th>
                    <th>{t("studio.analytics.likes")}</th>
                    <th>{t("studio.analytics.comments")}</th>
                    <th>{t("studio.analytics.unlocks")}</th>
                    <th>{t("studio.analytics.pointsCol")}</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.episodes.map((e) => (
                    <tr key={e.idx}>
                      <td>{t("studio.analytics.ep", { n: e.idx })}</td>
                      <td>{n(e.views)}</td>
                      <td>{pct(e.retention)}</td>
                      <td>{n(e.likes)}</td>
                      <td>{n(e.comments)}</td>
                      <td>{n(e.unlocks)}</td>
                      <td>{n(e.points)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <div className="stat__label">{label}</div>
      <div className="stat__value">{value}</div>
    </div>
  );
}
