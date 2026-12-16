import type { AdminAccountRow, Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation } from "@tanstack/react-query";
import { useDebounced } from "../lib/debounce.ts";
import { useSearchParams } from "react-router";
import { AccountPanel, tierKey } from "../components/AccountPanel.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi, adminDownload } from "../lib/api.ts";
import { useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { Avatar, Badge, Button, IconButton, NameLine, RowActions, SearchInput, SegmentedControl, SplitView, Table, Toolbar, ToolbarSpacer, useToast, type Tone } from "../ui/index.ts";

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
  const short = useShortDate();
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

  const toast = useToast();
  const copyId = (id: string) => void navigator.clipboard.writeText(id).then(() => toast(t("admin.copied")));
  const statusTone = (status: AdminAccountRow["status"]): Tone => (status === "active" ? "success" : status === "suspended" ? "danger" : "warning");

  return (
    <SplitView drawer={selected ? <AccountPanel key={selected} id={selected} onClose={() => update({ id: null })} /> : undefined}>
      <PageHeader />
      <Toolbar>
        <SearchInput placeholder={t("admin.accounts.search")} value={q} onChange={(v) => update({ q: v || null })} />
        <SegmentedControl label={t("admin.col.kind")} items={FILTERS.map((f) => ({ key: f.key, label: t(f.label) }))} value={filter.key} onChange={(k) => update({ filter: k === "all" ? null : k })} />
        <ToolbarSpacer />
        <Button size="sm" variant="secondary" icon="export" loading={exporting.isPending} onClick={() => exporting.mutate()}>{t("admin.export.open")}</Button>
      </Toolbar>
      <ErrorLine error={exporting.error} />
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="search" title="admin.accounts.empty" />}>
        {(rows) => (
          <Table
            rows={rows}
            rowKey={(r) => r.id}
            selected={selected}
            onRowClick={(r) => update({ id: r.id })}
            columns={[
              {
                key: "account",
                header: t("admin.col.account"),
                render: (r) => (
                  <span className="adm-who">
                    <Avatar size={22} name={r.displayName} />
                    <span className="adm-who__text">
                      <NameLine name={r.displayName || "—"} verified={r.verified} ai={r.kind === "character"} />
                      <span className="muted">{r.username ? `@${r.username}` : <span className="adm-mono">{r.id}</span>}</span>
                    </span>
                  </span>
                ),
              },
              { key: "kind", header: t("admin.col.kind"), render: (r) => t(`admin.kind.${r.kind}`) },
              { key: "tier", header: t("admin.col.tier"), render: (r) => (r.kind === "human" ? t(tierKey(r.tier)) : "—") },
              { key: "followers", header: t("admin.col.followers"), align: "end", render: (r) => r.followers.toLocaleString(locale) },
              { key: "points", header: t("admin.col.points"), align: "end", render: (r) => (r.kind === "human" ? r.points.toLocaleString(locale) : "—") },
              { key: "characters", header: t("admin.col.characters"), align: "end", render: (r) => (r.kind === "human" ? r.characters.toLocaleString(locale) : "—") },
              { key: "status", header: t("admin.col.status"), render: (r) => <Badge tone={statusTone(r.status)}>{t(`admin.status.${r.status}`)}</Badge> },
              { key: "created", header: t("admin.col.created"), render: (r) => short(r.createdAt) },
              {
                key: "actions",
                header: t("admin.col.actions"),
                align: "end",
                render: (r) => (
                  <RowActions>
                    <IconButton icon="copy-id" size="sm" label={t("admin.copyId")} onClick={() => copyId(r.id)} />
                    <IconButton icon="view" size="sm" label={t("admin.view")} onClick={() => update({ id: r.id })} />
                  </RowActions>
                ),
              },
            ]}
          />
        )}
      </PagedView>
    </SplitView>
  );
}
