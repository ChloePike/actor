import { HEAT_KINDS, type HeatPoolAllocationView, type HeatPoolRunView, type Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { Stat } from "../components/Charts.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi, adminDownload } from "../lib/api.ts";
import { useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { Badge, Button, Points, Table } from "../ui/index.ts";

/** Creator heat pool: monthly runs, and one month's allocations (?month=) with CSV and a rerun of a failed month */
export default function HeatPool() {
  const month = useSearchParams()[0].get("month");
  return (
    <>
      <PageHeader />
      {month ? <Run month={month} /> : <Runs />}
    </>
  );
}

function StatusTag({ status }: { status: HeatPoolRunView["status"] }) {
  const t = useT();
  return <Badge tone={status === "failed" ? "warning" : "neutral"}>{t(`admin.heat.status.${status}`)}</Badge>;
}

function Runs() {
  const t = useT();
  const locale = useLocale();
  const short = useShortDate();
  const list = usePaged(["heat-runs"], (cursor) => adminApi<Page<HeatPoolRunView>>("/heat-pool/runs", { query: { cursor } }));
  const n = (v: number) => v.toLocaleString(locale);
  return (
    <PagedView query={list} skeleton={<TableSkeleton rows={6} cols={7} />} empty={<Empty icon="orders" title="admin.heat.empty" text="admin.heat.emptyText" />}>
      {(rows) => (
        <div className="adm-table-pad">
          <Table
            rows={rows}
            rowKey={(r) => r.month}
            columns={[
              { key: "month", header: t("admin.heat.month"), render: (r) => <Link to={`/heat-pool?month=${r.month}`}>{r.month}</Link> },
              { key: "status", header: t("admin.col.status"), render: (r) => <StatusTag status={r.status} /> },
              { key: "revenue", header: t("admin.heat.revenue"), align: "end", render: (r) => n(r.revenue) },
              { key: "pool", header: t("admin.heat.pool"), render: (r) => <Points value={n(r.pool)} label={t("common.points")} /> },
              { key: "recipients", header: t("admin.heat.recipients"), align: "end", render: (r) => n(r.recipients) },
              { key: "paid", header: t("admin.heat.paid"), align: "end", render: (r) => n(r.paid) },
              { key: "finished", header: t("admin.heat.finished"), render: (r) => (r.finishedAt ? short(r.finishedAt) : "—") },
            ]}
          />
        </div>
      )}
    </PagedView>
  );
}

function Run({ month }: { month: string }) {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const short = useShortDate();
  const head = useQuery({ queryKey: ["heat-run", month], queryFn: () => adminApi<{ run: HeatPoolRunView; allocations: Page<HeatPoolAllocationView> }>(`/heat-pool/runs/${month}`, { query: { limit: 1 } }) });
  const list = usePaged(["heat-allocations", month], async (cursor) => (await adminApi<{ allocations: Page<HeatPoolAllocationView> }>(`/heat-pool/runs/${month}`, { query: { cursor } })).allocations);
  const exporting = useMutation({ mutationFn: () => adminDownload(`/heat-pool/runs/${month}/export`, {}, `heat_pool_${month}.csv`) });
  const rerun = useMutation({
    mutationFn: () => adminApi(`/heat-pool/runs/${month}`, { method: "POST" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["heat-run", month] }),
  });
  const n = (v: number) => v.toLocaleString(locale);
  const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
  return (
    <>
      <div className="adm-toolbar">
        <Link to="/heat-pool">{t("admin.heat.back")}</Link>
        <span className="grow" />
        <Button size="sm" variant="secondary" disabled={exporting.isPending} onClick={() => exporting.mutate()}>{t("admin.export.open")}</Button>
        {head.data?.run.status === "failed" ? <Button size="sm" disabled={rerun.isPending} onClick={() => rerun.mutate()}>{t("admin.heat.rerun")}</Button> : null}
      </div>
      <ErrorLine error={exporting.error ?? rerun.error} />
      <QueryView query={head} skeleton={<TableSkeleton rows={1} cols={5} />}>
        {({ run }) => (
          <>
            <div className="adm-stats">
              <Stat label={t("admin.heat.month")} value={run.month} note={<StatusTag status={run.status} />} />
              <Stat label={t("admin.heat.revenue")} value={n(run.revenue)} />
              <Stat label={t("admin.heat.pool")} value={n(run.pool)} note={t("admin.heat.shares", { share: pct(run.share), gold: pct(run.goldShare) })} />
              <Stat label={t("admin.heat.recipients")} value={n(run.recipients)} note={t("admin.heat.totalScore", { n: n(Math.round(run.totalScore)) })} />
              <Stat label={t("admin.heat.paid")} value={n(run.paid)} note={run.finishedAt ? short(run.finishedAt) : undefined} />
            </div>
            {run.error ? <p className="adm-note">{t("admin.heat.error", { error: run.error })}</p> : null}
          </>
        )}
      </QueryView>
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="orders" title="admin.heat.noAllocations" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <Table
              rows={rows}
              rowKey={(a) => a.account.id}
              columns={[
                { key: "account", header: t("admin.col.account"), render: (a) => <Link to={`/accounts?id=${a.account.id}`}>{a.account.username ? `@${a.account.username}` : a.account.id}</Link> },
                ...HEAT_KINDS.map((k) => ({ key: k, header: t(`admin.heat.kind.${k}`), render: (a: HeatPoolAllocationView) => n(a.counts[k] ?? 0) })),
                { key: "score", header: t("admin.heat.score"), align: "end", render: (a) => (a.weight === 1 ? n(a.score) : `${n(a.score)} × ${a.weight}`) },
                { key: "points", header: t("common.points"), align: "end", render: (a) => <Points value={n(a.points)} label={t("common.points")} /> },
                { key: "paid", header: t("admin.heat.paidAt"), align: "end", render: (a) => (a.paidAt ? short(a.paidAt) : "—") },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
