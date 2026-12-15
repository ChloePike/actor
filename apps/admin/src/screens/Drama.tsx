import type { AdminSeriesView, Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Chip, DataTable, Tag } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Confirm } from "../components/Confirm.tsx";
import { DramaRules } from "../components/DramaRules.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { dateTime } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { useCan } from "../lib/session.tsx";

const FILTERS = ["all", "ongoing", "completed", "draft", "reported", "removed"] as const;

/**
 * Series list with takedown and restore (board AdminDrama). Takedown refunds every unlock through the drama.refund
 * job; both actions are written to the audit log by the API. "Reported" lists series with open reports on their
 * episodes or episode comments; the reports themselves are handled in the moderation queue.
 */
export default function Drama() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const status = FILTERS.find((f) => f === params.get("status")) ?? "all";
  const list = usePaged(["series", status], (cursor) => adminApi<Page<AdminSeriesView>>("/series", { query: { status, cursor } }));
  const [target, setTarget] = useState<AdminSeriesView | null>(null);
  const act = useMutation({
    mutationFn: (s: AdminSeriesView) => adminApi(`/content/series/${s.id}`, { method: "POST", body: { action: s.status === "removed" ? "restore" : "remove" } }),
    onSuccess: () => {
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ["series"] });
    },
  });
  const [rules, setRules] = useState(false);
  const canConfig = useCan("config");
  const pricing = (s: AdminSeriesView) => {
    const p = s.pricing;
    if (p.mode === "free") return t("drama.pricing.free");
    if (p.mode === "series_only") return t("drama.pricing.seriesOnly", { price: p.seriesPrice });
    const each = t("drama.pricing.perEpisode", { n: p.freeEpisodes, price: p.pricePerEpisode });
    return p.seriesPrice === undefined ? each : `${each} · ${t("drama.pricing.wholeSeries", { price: p.seriesPrice })}`;
  };
  const removing = target?.status !== "removed";

  return (
    <>
      <PageHeader title="admin.nav.drama">
        {canConfig ? <Button size="sm" variant="secondary" onClick={() => setRules(true)}>{t("admin.drama.rules")}</Button> : null}
      </PageHeader>
      <div className="adm-toolbar">
        {FILTERS.map((f) => (
          <Chip key={f} selected={f === status} onClick={() => setParams(f === "all" ? {} : { status: f }, { replace: true })}>
            {t(f === "all" ? "admin.drama.all" : f === "reported" ? "admin.drama.reported" : `drama.status.${f}`)}
          </Chip>
        ))}
      </div>
      <PagedView query={list} skeleton={<TableSkeleton cols={7} />} empty={<Empty icon="video" title="admin.drama.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                { key: "title", header: t("admin.col.series"), render: (r) => <span dir="auto">{r.title}</span> },
                { key: "lead", header: t("admin.col.lead"), render: (r) => (r.lead.username ? `@${r.lead.username}` : r.lead.id) },
                { key: "owner", header: t("admin.col.owner"), render: (r) => (r.owner.username ? `@${r.owner.username}` : r.owner.id) },
                { key: "episodes", header: t("admin.col.episodes"), align: "end", render: (r) => r.episodes.toLocaleString(locale) },
                { key: "status", header: t("admin.col.status"), render: (r) => <Tag strong={r.status === "removed"}>{t(`drama.status.${r.status}`)}</Tag> },
                { key: "pricing", header: t("admin.col.pricing"), render: pricing },
                ...(status === "reported" ? [{ key: "reports", header: t("admin.drama.openReports"), align: "end" as const, render: (r: AdminSeriesView) => (r.openReports ?? 0).toLocaleString(locale) }] : []),
                { key: "created", header: t("admin.col.created"), render: (r) => dateTime(r.createdAt, locale) },
                {
                  key: "actions",
                  header: "",
                  align: "end",
                  render: (r) => (
                    <Button size="sm" variant="secondary" onClick={() => { act.reset(); setTarget(r); }}>
                      {t(r.status === "removed" ? "admin.drama.restore" : "admin.drama.takeDown")}
                    </Button>
                  ),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      {rules ? <DramaRules onClose={() => setRules(false)} /> : null}
      {target ? (
        <Confirm
          title={t(removing ? "admin.drama.takeDownTitle" : "admin.drama.restoreTitle", { title: target.title })}
          text={t(removing ? "admin.drama.takeDownText" : "admin.drama.restoreText")}
          confirmLabel={t(removing ? "admin.drama.takeDown" : "admin.drama.restore")}
          pending={act.isPending}
          error={act.error}
          onConfirm={() => act.mutate(target)}
          onClose={() => setTarget(null)}
        />
      ) : null}
    </>
  );
}
