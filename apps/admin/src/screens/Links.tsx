import type { AdminLinkView, BlockedDomainsView, Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Confirm, ConfirmButton } from "../components/Confirm.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { dateTime } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { Badge, Button, Chip, SearchInput, Table, TextField, IconButton, RowActions, SegmentedControl } from "../ui/index.ts";

const SORTS = [
  { key: "clicks", label: "admin.links.clicks" },
  { key: "recent", label: "admin.links.recent" },
  { key: "blocked", label: "admin.links.blocked" },
] as const;

/** Links in user content: every /l/<code> target. Staff block a link or a whole domain (antispam.text.domains). */
export default function Links() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const sort = SORTS.find((s) => s.key === params.get("sort")) ?? SORTS[0];
  const term = useDebounced(q.trim());
  const list = usePaged(["links", sort.key, term], (cursor) => adminApi<Page<AdminLinkView>>("/links", { query: { sort: sort.key, q: term, cursor } }));
  const domains = useQuery({ queryKey: ["links-domains"], queryFn: () => adminApi<BlockedDomainsView>("/links/domains") });
  const [domain, setDomain] = useState("");
  const [confirm, setConfirm] = useState<{ domain: string; blocked: boolean } | null>(null);
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["links"] });
    void qc.invalidateQueries({ queryKey: ["links-domains"] });
  };
  const setLink = useMutation({
    mutationFn: (v: { code: string; blocked: boolean }) => adminApi<AdminLinkView>(`/links/${v.code}/blocked`, { method: "PUT", body: { blocked: v.blocked } }),
    onSuccess: done,
  });
  const setDomainBlocked = useMutation({
    mutationFn: (v: { domain: string; blocked: boolean }) => adminApi<BlockedDomainsView>("/links/domains", { method: "PUT", body: v }),
    onSuccess: () => {
      setConfirm(null);
      setDomain("");
      done();
    },
  });
  const update = (patch: Record<string, string | null>) =>
    setParams((p) => {
      for (const [k, v] of Object.entries(patch)) v ? p.set(k, v) : p.delete(k);
      return p;
    }, { replace: true });

  return (
    <>
      <PageHeader />
      <div className="adm-toolbar">
        <SearchInput placeholder={t("admin.links.search")} value={q} onChange={(v) => update({ q: v || null })} />
        <SegmentedControl
          value={term ? null : sort.key}
          onChange={(k) => update({ sort: k === "clicks" ? null : k, q: null })}
          items={SORTS.map((s) => ({ key: s.key, label: t(s.label) }))}
        />
      </div>
      <div className="adm-toolbar adm-bar">
        <span className="adm-wide"><TextField label={t("admin.links.domainField")} placeholder={t("admin.links.domainField")} value={domain} onChange={setDomain} /></span>
        <Button size="sm" variant="secondary" icon="domain" disabled={!domain.trim()} onClick={() => { setDomainBlocked.reset(); setConfirm({ domain: domain.trim(), blocked: true }); }}>{t("admin.links.blockDomain")}</Button>
      </div>
      {domains.data?.domains.length ? (
        <div className="adm-toolbar" aria-label={t("admin.links.blockedDomains")}>
          {domains.data.domains.map((d) => (
            <Chip key={d} selected onClick={() => { setDomainBlocked.reset(); setConfirm({ domain: d, blocked: false }); }}>{`${d} ×`}</Chip>
          ))}
        </div>
      ) : null}
      {confirm ? null : <ErrorLine error={setLink.error ?? setDomainBlocked.error} />}
      <PagedView query={list} skeleton={<TableSkeleton cols={6} />} empty={<Empty icon="links" title={sort.key === "blocked" && !term ? "admin.links.emptyBlocked" : "admin.links.empty"} />}>
        {(rows) => (
          <div className="adm-table-pad">
            <Table
              rows={rows}
              rowKey={(r) => r.code}
              columns={[
                { key: "code", header: t("admin.links.code"), render: (r) => <code>{r.code}</code> },
                { key: "url", header: t("admin.links.target"), render: (r) => <span className="ellipsis" style={{ maxWidth: 360, display: "inline-block" }} title={r.url}>{r.url}</span> },
                { key: "clicks", header: t("admin.links.clicks"), render: (r) => r.clicks.toLocaleString(locale) },
                { key: "created", header: t("admin.col.created"), render: (r) => dateTime(r.createdAt, locale) },
                {
                  key: "status",
                  header: t("admin.col.status"),
                  render: (r) => (
                    <span className="row" style={{ gap: 4 }}>
                      {r.blockedAt ? <Badge tone="warning">{t("admin.links.blockedAt", { at: dateTime(r.blockedAt, locale) })}</Badge> : <Badge>{t("admin.links.active")}</Badge>}
                      {r.domainBlocked ? <Badge tone="warning">{t("admin.links.domainBlocked")}</Badge> : null}
                    </span>
                  ),
                },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (r) => (
                    <RowActions>
                      {r.blockedAt ? <IconButton icon="restore" label={t("admin.links.unblock")} size="sm" disabled={setLink.isPending} onClick={() => setLink.mutate({ code: r.code, blocked: false })} /> : <ConfirmButton iconOnly danger icon="block" disabled={setLink.isPending} label={t("admin.links.block")} title={t("admin.confirm.blockLink.title")} text={t("admin.confirm.blockLink.text")} onConfirm={() => setLink.mutate({ code: r.code, blocked: true })} />}
                      <IconButton icon="domain" label={t(r.domainBlocked ? "admin.links.unblockDomain" : "admin.links.blockDomain")} size="sm" onClick={() => { setDomainBlocked.reset(); setConfirm({ domain: r.host, blocked: !r.domainBlocked }); }} />
                    </RowActions>
                  ),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      {confirm ? (
        <Confirm
          title={t(confirm.blocked ? "admin.links.blockDomainTitle" : "admin.links.unblockDomainTitle", { domain: confirm.domain })}
          text={t(confirm.blocked ? "admin.links.blockDomainText" : "admin.links.unblockDomainText")}
          confirmLabel={t(confirm.blocked ? "admin.links.blockDomain" : "admin.links.unblockDomain")}
          pending={setDomainBlocked.isPending}
          error={setDomainBlocked.error}
          onConfirm={() => setDomainBlocked.mutate(confirm)}
          onClose={() => setConfirm(null)}
        />
      ) : null}
    </>
  );
}
