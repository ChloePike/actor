import type { AdminAccountRow, Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Avatar, Button, Chip, DataTable, NameLine, SearchField, Tag } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useDebounced } from "../lib/debounce.ts";
import { useSearchParams } from "react-router";
import { AccountPanel, tierKey } from "../components/AccountPanel.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi, adminDownload } from "../lib/api.ts";
import { date } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";

const FILTERS = [
  { key: "all", label: "admin.filter.all", query: {} },
  { key: "human", label: "admin.filter.humans", query: { kind: "human" } },
  { key: "character", label: "admin.filter.characters", query: { kind: "character" } },
  { key: "blue", label: "admin.filter.blue", query: { flag: "blue" } },
  { key: "gold", label: "admin.filter.gold", query: { flag: "gold" } },
  { key: "restricted", label: "admin.filter.restricted", query: { flag: "restricted" } },
  { key: "suspended", label: "admin.filter.suspended", query: { status: "suspended" } },
] as const;

export default function Accounts() {
  const t = useT();
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const filter = FILTERS.find((f) => f.key === params.get("filter")) ?? FILTERS[0];
  const selected = params.get("id");
  const term = useDebounced(q.trim());
  const list = usePaged(["accounts", term, filter.key], (cursor) => adminApi<Page<AdminAccountRow>>("/accounts", { query: { q: term, cursor, ...filter.query } }));
  const exporting = useMutation({ mutationFn: () => adminDownload("/accounts/export", { q: term, ...filter.query }, "accounts.csv") });
  const update = (patch: Record<string, string | null>) =>
    setParams((p) => {
      for (const [k, v] of Object.entries(patch)) v ? p.set(k, v) : p.delete(k);
      return p;
    }, { replace: true });

  return (
    <>
      <div className={selected ? "adm-split adm-split--open" : "adm-split"}>
        <div>
          <PageHeader />
          <div className="adm-toolbar">
            <SearchField placeholder={t("admin.accounts.search")} value={q} onChange={(v) => update({ q: v || null })} />
            {FILTERS.map((f) => (
              <Chip key={f.key} selected={f.key === filter.key} onClick={() => update({ filter: f.key === "all" ? null : f.key })}>{t(f.label)}</Chip>
            ))}
            <Button size="sm" variant="secondary" disabled={exporting.isPending} onClick={() => exporting.mutate()}>{t("admin.export.open")}</Button>
          </div>
          <ErrorLine error={exporting.error} />
          <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="search" title="admin.accounts.empty" />}>
            {(rows) => (
              <div className="adm-table-pad">
                <DataTable
                  rows={rows}
                  rowKey={(r) => r.id}
                  selected={selected}
                  onRowClick={(r) => update({ id: r.id })}
                  columns={[
                    { key: "username", header: t("admin.col.username"), render: (r) => (r.username ? `@${r.username}` : <span className="adm-mono">{r.id}</span>) },
                    { key: "name", header: t("admin.col.name"), render: (r) => <span className="adm-who"><Avatar size={28} /><NameLine name={r.displayName || "—"} verified={r.verified} ai={r.kind === "character"} /></span> },
                    { key: "kind", header: t("admin.col.kind"), render: (r) => t(`admin.kind.${r.kind}`) },
                    { key: "tier", header: t("admin.col.tier"), render: (r) => (r.kind === "human" ? t(tierKey(r.tier)) : "—") },
                    { key: "followers", header: t("admin.col.followers"), align: "end", render: (r) => r.followers.toLocaleString(locale) },
                    { key: "points", header: t("admin.col.points"), align: "end", render: (r) => (r.kind === "human" ? r.points.toLocaleString(locale) : "—") },
                    { key: "characters", header: t("admin.col.characters"), align: "end", render: (r) => (r.kind === "human" ? r.characters.toLocaleString(locale) : "—") },
                    { key: "status", header: t("admin.col.status"), render: (r) => <Tag strong={r.status !== "active"}>{t(`admin.status.${r.status}`)}</Tag> },
                    { key: "created", header: t("admin.col.created"), render: (r) => date(r.createdAt, locale) },
                  ]}
                />
              </div>
            )}
          </PagedView>
        </div>
        {selected ? (
          <div className="adm-split__panel">
            <AccountPanel key={selected} id={selected} onClose={() => update({ id: null })} />
          </div>
        ) : null}
      </div>
    </>
  );
}
