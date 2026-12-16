import type { AdminSeriesView, DramaCategory, Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Avatar, Button, Chip, DataTable, NameLine, Points, SearchField, Tag } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Confirm } from "../components/Confirm.tsx";
import { DramaRules } from "../components/DramaRules.tsx";
import { PageSave } from "../components/PageSave.tsx";
import { SavedMeta } from "../components/SavedMeta.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useConfigValues } from "../lib/config.ts";
import { useDebounced } from "../lib/debounce.ts";
import { useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { useCan } from "../lib/session.tsx";

const FILTERS = ["all", "ongoing", "completed", "draft", "reported", "removed"] as const;

/**
 * Series list with takedown and restore (board AdminDrama). Takedown refunds every unlock through the drama.refund
 * job; both actions are written to the audit log by the API. "Reported" lists series with open reports on themselves,
 * their episodes or episode comments; single reports are handled in the moderation queue, a series' reports can be
 * dismissed together here. Search takes title words or "@username" for the operator or lead.
 */
export default function Drama() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const status = FILTERS.find((f) => f === params.get("status")) ?? "all";
  const q = params.get("q") ?? "";
  const term = useDebounced(q.trim());
  const list = usePaged(["series", status, term], (cursor) => adminApi<Page<AdminSeriesView>>("/series", { query: { status, q: term, cursor } }));
  const update = (next: { status?: string; q?: string }) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) if (v && v !== "all") p.set(k, v); else p.delete(k);
    setParams(p, { replace: true });
  };
  const [target, setTarget] = useState<AdminSeriesView | null>(null);
  const [pending, setPending] = useState<{ kind: "nsfw" | "dismiss"; series: AdminSeriesView } | null>(null);
  const [categories, setCategories] = useState<AdminSeriesView | null>(null);
  const quick = useMutation({
    mutationFn: (p: { kind: "nsfw" | "dismiss"; series: AdminSeriesView }) =>
      p.kind === "nsfw"
        ? adminApi(`/content/series/${p.series.id}/nsfw`, { method: "PUT", body: { nsfw: true, notify: true } })
        : adminApi(`/series/${p.series.id}/reports/dismiss`, { method: "POST" }),
    onSuccess: () => {
      setPending(null);
      void qc.invalidateQueries({ queryKey: ["series"] });
    },
  });
  const act = useMutation({
    mutationFn: (s: AdminSeriesView) => adminApi(`/content/series/${s.id}`, { method: "POST", body: { action: s.status === "removed" ? "restore" : "remove" } }),
    onSuccess: () => {
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ["series"] });
    },
  });
  const short = useShortDate();
  const canConfig = useCan("config");
  const canCurate = useCan("curation");
  const canModerate = useCan("moderation");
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
      <PageHeader meta={canConfig ? <SavedMeta keys={["drama.pricing_bounds"]} /> : undefined} />
      <div className="adm-toolbar">
        <SearchField placeholder={t("admin.drama.search")} value={q} onChange={(v) => update({ q: v })} />
        {FILTERS.map((f) => (
          <Chip key={f} selected={f === status} onClick={() => update({ status: f })}>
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
                {
                  key: "title",
                  header: t("admin.col.series"),
                  render: (r) => (
                    <span className="adm-thumbline">
                      <span role="img" aria-label={t("admin.drama.cover")} className="adm-cover" style={r.cover ? { backgroundImage: `url("${r.cover}")` } : undefined} />
                      <span className="adm-ellipsis" dir="auto">{r.title}</span>
                    </span>
                  ),
                },
                {
                  key: "lead",
                  header: t("admin.col.lead"),
                  render: (r) => (
                    <span className="adm-thumbline" title={r.lead.username ? `@${r.lead.username}` : r.lead.id}>
                      <Avatar src={r.lead.avatar ?? undefined} size={28} />
                      <NameLine name={r.lead.displayName} verified={r.lead.verified} ai />
                    </span>
                  ),
                },
                { key: "owner", header: t("admin.col.owner"), render: (r) => (r.owner.username ? `@${r.owner.username}` : r.owner.id) },
                { key: "episodes", header: t("admin.col.episodes"), align: "end", render: (r) => r.episodes.toLocaleString(locale) },
                {
                  key: "status",
                  header: t("admin.col.status"),
                  render: (r) => (
                    <span className="row" style={{ gap: 4 }}>
                      <Tag strong={r.status === "removed"}>{t(`drama.status.${r.status}`)}</Tag>
                      {r.nsfw ? <Tag>NSFW</Tag> : null}
                    </span>
                  ),
                },
                { key: "pricing", header: t("admin.col.pricing"), render: pricing },
                { key: "revenue", header: t("admin.drama.revenue7d"), align: "end", render: (r) => (r.revenue7d ? <Points value={r.revenue7d.toLocaleString(locale)} size={15} label={t("common.points")} /> : "—") },
                ...(status === "reported" ? [{ key: "reports", header: t("admin.drama.openReports"), align: "end" as const, render: (r: AdminSeriesView) => (r.openReports ?? 0).toLocaleString(locale) }] : []),
                { key: "created", header: t("admin.col.created"), render: (r) => short(r.createdAt) },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (r) => (
                    <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                      <Button size="sm" variant="secondary" onClick={() => { act.reset(); setTarget(r); }}>
                        {t(r.status === "removed" ? "admin.drama.restore" : "admin.drama.takeDown")}
                      </Button>
                      {canCurate && r.status !== "removed" ? (
                        <>
                          <Button size="sm" variant="secondary" onClick={() => navigate(`/content/featured?${new URLSearchParams({ placement: "drama", subject: "series", ref: r.id })}`)}>{t("admin.drama.feature")}</Button>
                          <Button size="sm" variant="secondary" onClick={() => setCategories(r)}>{t("admin.drama.categories")}</Button>
                        </>
                      ) : null}
                      {canModerate && r.openReports ? (
                        <>
                          {!r.nsfw ? <Button size="sm" variant="secondary" onClick={() => { quick.reset(); setPending({ kind: "nsfw", series: r }); }}>{t("admin.drama.markNsfw")}</Button> : null}
                          <Button size="sm" variant="secondary" onClick={() => { quick.reset(); setPending({ kind: "dismiss", series: r }); }}>{t("admin.drama.dismiss")}</Button>
                        </>
                      ) : null}
                    </span>
                  ),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      {canConfig ? <PageSave><DramaRules /></PageSave> : null}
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
      {pending ? (
        <Confirm
          title={t(pending.kind === "nsfw" ? "admin.drama.nsfwTitle" : "admin.drama.dismissTitle", { title: pending.series.title })}
          text={t(pending.kind === "nsfw" ? "admin.drama.nsfwText" : "admin.drama.dismissText")}
          confirmLabel={t(pending.kind === "nsfw" ? "admin.drama.markNsfw" : "admin.drama.dismiss")}
          pending={quick.isPending}
          error={quick.error}
          onConfirm={() => quick.mutate(pending)}
          onClose={() => setPending(null)}
        />
      ) : null}
      {categories ? <CategoriesDialog series={categories} onClose={() => setCategories(null)} /> : null}
    </>
  );
}

/** The shelf categories of one series (config drama.categories), replaced as a whole. */
function CategoriesDialog({ series, onClose }: { series: AdminSeriesView; onClose: () => void }) {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const cats = useConfigValues<{ "drama.categories": DramaCategory[] }>(["drama.categories"]);
  const current = useQuery({ queryKey: ["series-categories", series.id], queryFn: () => adminApi<{ categories: string[] }>(`/series/${series.id}/categories`) });
  const [picked, setPicked] = useState<string[] | null>(null);
  const save = useMutation({
    mutationFn: (categories: string[]) => adminApi(`/series/${series.id}/categories`, { method: "PUT", body: { categories } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["series-categories", series.id] });
      void qc.invalidateQueries({ queryKey: ["drama-category"] });
      onClose();
    },
  });
  return (
    <Confirm
      title={t("admin.drama.categoriesTitle", { title: series.title })}
      confirmLabel={t("common.save")}
      pending={save.isPending || !picked}
      error={save.error}
      onConfirm={() => picked && save.mutate(picked)}
      onClose={onClose}
    >
      <QueryView query={cats} skeleton={<TableSkeleton rows={1} cols={3} />}>
        {(v) => {
          const all = v["drama.categories"];
          const chosen = picked ?? current.data?.categories.filter((k) => all.some((c) => c.key === k)) ?? [];
          if (!all.length) return <p className="muted">{t("admin.drama.categoriesNone")}</p>;
          return (
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              {all.map((c) => (
                <Chip
                  key={c.key}
                  selected={chosen.includes(c.key)}
                  onClick={() => setPicked(chosen.includes(c.key) ? chosen.filter((k) => k !== c.key) : [...chosen, c.key])}
                >
                  {c.names[locale] ?? c.key}
                </Chip>
              ))}
            </div>
          );
        }}
      </QueryView>
      <ErrorLine error={current.error} />
    </Confirm>
  );
}
