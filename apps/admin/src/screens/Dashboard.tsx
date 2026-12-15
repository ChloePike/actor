import type { CostAlertView, DashboardDay, DashboardView } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, DataTable, Tag } from "@app/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { Bars, RangeChips, Stat } from "../components/Charts.tsx";
import { ExportSheet } from "../components/ExportSheet.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PanelSkeleton, QueryView } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { utcDay } from "../lib/config.ts";
import { money } from "../lib/format.ts";
import { useCan } from "../lib/session.tsx";

const DAY = 86_400_000;
const sum = (days: DashboardDay[], f: (d: DashboardDay) => number) => days.reduce((n, d) => n + f(d), 0);
const revenueOf = (d: DashboardDay) => d.revenue.subscriptions + d.revenue.points + d.revenue.cuts + d.revenue.boost;
const pct = (n: number | null, locale: string) => (n === null ? "-" : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(n));

/** Daily aggregates rolled up hourly by the jobs Worker; today's row is partial until the day ends (UTC). */
export default function Dashboard() {
  const t = useT();
  const locale = useLocale();
  const [range, setRange] = useState<1 | 7 | 30>(7);
  const [exporting, setExporting] = useState(false);
  const to = utcDay(Date.now());
  const from = utcDay(Date.now() - (range - 1) * DAY);
  const q = useQuery({ queryKey: ["dashboard", from, to], queryFn: () => adminApi<DashboardView>("/dashboard", { query: { from, to } }) });
  const usd = (cents: number) => money(cents, "USD", locale);
  const n = (v: number) => v.toLocaleString(locale);

  return (
    <>
      <PageHeader title="admin.nav.dashboard">
        <RangeChips days={range} onChange={setRange} />
        <Button size="sm" variant="secondary" onClick={() => setExporting(true)}>{t("admin.export.open")}</Button>
      </PageHeader>
      {exporting ? <ExportSheet from={from} to={to} onClose={() => setExporting(false)} /> : null}
      <p className="muted adm-section" style={{ paddingBottom: 0 }}>{t("admin.dash.utcNote")}</p>
      <QueryView query={q} skeleton={<PanelSkeleton />} isEmpty={(d) => !d.days.length} empty={<Empty icon="trend" title="admin.dash.empty" />}>
        {({ days, alerts }) => {
          const last = days[days.length - 1]!;
          const retained = [...days].reverse().find((d) => d.retainedD1 !== null)?.retainedD1 ?? null;
          const points = new Map<string, number>();
          for (const d of days) for (const [k, v] of Object.entries(d.points)) points.set(k, (points.get(k) ?? 0) + v);
          const other = sum(days, (d) => d.otherCurrencyOrders);
          return (
            <>
              <CostAlerts alerts={alerts} />
              <div className="adm-stats">
                <Stat label={t("admin.dash.signups")} value={n(sum(days, (d) => d.signups))} />
                <Stat label={t("admin.dash.dau")} value={n(last.dau)} note={t("admin.dash.wau", { n: n(last.wau) })} />
                <Stat label={t("admin.dash.retainedD1")} value={pct(retained, locale)} />
                <Stat label={t("admin.dash.revenue")} value={usd(sum(days, revenueOf))} note={other ? t("admin.dash.otherCurrency", { n: other }) : undefined} />
                <Stat label={t("admin.dash.cost")} value={usd(sum(days, (d) => d.cost))} />
                <Stat label={t("admin.dash.messages")} value={n(sum(days, (d) => d.messages.human + d.messages.character))} />
              </div>
              {days.length > 1 ? (
                <div className="adm-grid2">
                  <Bars title={t("admin.dash.dau")} points={days.map((d) => ({ label: d.day, value: d.dau }))} format={n} />
                  <Bars title={t("admin.dash.signups")} points={days.map((d) => ({ label: d.day, value: d.signups }))} format={n} />
                  <Bars title={t("admin.dash.revenue")} points={days.map((d) => ({ label: d.day, value: revenueOf(d) }))} format={usd} />
                  <Bars title={t("admin.dash.cost")} points={days.map((d) => ({ label: d.day, value: d.cost }))} format={usd} />
                </div>
              ) : null}
              <section className="adm-section">
                <h2>{t("admin.dash.byDay")}</h2>
                <DataTable
                  rows={[...days].reverse()}
                  rowKey={(d) => d.day}
                  columns={[
                    { key: "day", header: t("admin.col.day"), render: (d) => d.day },
                    { key: "signups", header: t("admin.dash.signups"), align: "end", render: (d) => n(d.signups) },
                    { key: "dau", header: t("admin.dash.dau"), align: "end", render: (d) => n(d.dau) },
                    { key: "d1", header: t("admin.dash.retainedD1"), align: "end", render: (d) => pct(d.retainedD1, locale) },
                    { key: "d7", header: t("admin.dash.retainedD7"), align: "end", render: (d) => pct(d.retainedD7, locale) },
                    { key: "posts", header: t("admin.dash.posts"), align: "end", render: (d) => t("admin.dash.split", { human: n(d.posts.human), character: n(d.posts.character) }) },
                    { key: "replies", header: t("admin.dash.replies"), align: "end", render: (d) => t("admin.dash.split", { human: n(d.replies.human), character: n(d.replies.character) }) },
                    { key: "stories", header: t("admin.dash.stories"), align: "end", render: (d) => t("admin.dash.split", { human: n(d.stories.human), character: n(d.stories.character) }) },
                    { key: "messages", header: t("admin.dash.messages"), align: "end", render: (d) => t("admin.dash.split", { human: n(d.messages.human), character: n(d.messages.character) }) },
                    { key: "episodes", header: t("admin.dash.episodes"), align: "end", render: (d) => n(d.episodes) },
                  ]}
                />
                <p className="muted">{t("admin.dash.splitNote")}</p>
              </section>
              <div className="adm-grid2">
                <section>
                  <h2 style={{ margin: "0 0 10px", fontSize: 16 }}>{t("admin.dash.revenueSplit")}</h2>
                  <DataTable
                    rows={(["subscriptions", "points", "cuts", "boost"] as const).map((k) => ({ k, v: sum(days, (d) => d.revenue[k]) }))}
                    rowKey={(r) => r.k}
                    columns={[
                      { key: "k", header: t("admin.dash.source"), render: (r) => t(`admin.dash.rev.${r.k}`) },
                      { key: "v", header: t("admin.col.amount"), align: "end", render: (r) => usd(r.v) },
                    ]}
                  />
                </section>
                <section>
                  <h2 style={{ margin: "0 0 10px", fontSize: 16 }}>{t("admin.dash.pointsFlow")}</h2>
                  {points.size ? (
                    <DataTable
                      rows={[...points].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))}
                      rowKey={(r) => r[0]}
                      columns={[
                        { key: "reason", header: t("admin.dash.reason"), render: (r) => <span className="adm-mono">{r[0]}</span> },
                        { key: "points", header: t("admin.dash.points"), align: "end", render: (r) => (r[1] > 0 ? `+${n(r[1])}` : n(r[1])) },
                      ]}
                    />
                  ) : <p className="muted">{t("admin.dash.noPoints")}</p>}
                </section>
              </div>
            </>
          );
        }}
      </QueryView>
    </>
  );
}

/** Budget alerts not yet dismissed; dismissing and pausing happen on the costs page. */
export function CostAlerts({ alerts, actions }: { alerts: CostAlertView[]; actions?: (a: CostAlertView) => React.ReactNode }) {
  const t = useT();
  const locale = useLocale();
  const costs = useCan("costs");
  if (!alerts.length) return null;
  return (
    <>
      {alerts.map((a) => (
        <div key={`${a.day}:${a.scope}:${a.character?.id ?? ""}`} className="adm-banner" role="alert">
          <Tag strong>{t("admin.cost.alert")}</Tag>
          <span style={{ flex: 1 }}>
            {a.scope === "total"
              ? t("admin.cost.alertTotal", { day: a.day, cost: money(a.cost, "USD", locale), limit: money(a.limit, "USD", locale) })
              : t("admin.cost.alertCharacter", { day: a.day, name: a.character?.username ? `@${a.character.username}` : (a.character?.id ?? ""), cost: money(a.cost, "USD", locale), limit: money(a.limit, "USD", locale) })}
          </span>
          {actions ? actions(a) : costs ? <Link to="/costs">{t("admin.cost.open")}</Link> : null}
        </div>
      ))}
    </>
  );
}
