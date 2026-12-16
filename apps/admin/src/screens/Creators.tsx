import type { CreatorApplication, CreatorMember, Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Chip, DataTable } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Confirm, ConfirmButton } from "../components/Confirm.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";

const TABS = ["applications", "approved", "suspended"] as const;
type Tab = (typeof TABS)[number];

/** Creator program: applications awaiting review (oldest first), members, and members removed from the program. */
export default function Creators() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((x) => x === params.get("tab")) ?? "applications";
  return (
    <>
      <PageHeader />
      <div className="adm-toolbar">
        {TABS.map((x) => <Chip key={x} selected={tab === x} onClick={() => setParams({ tab: x }, { replace: true })}>{t(`admin.creators.tab.${x}`)}</Chip>)}
      </div>
      {tab === "applications" ? <Applications /> : <Members status={tab} />}
    </>
  );
}

function Applications() {
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["creators"], queryFn: () => adminApi<{ items: CreatorApplication[] }>("/creator-applications") });
  const decide = useMutation({
    mutationFn: (v: { id: string; approve: boolean }) => adminApi(`/creator-applications/${v.id}`, { method: "POST", body: { approve: v.approve } }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["creators"] }),
  });
  return (
    <>
      <ErrorLine error={decide.error} />
      <QueryView query={q} skeleton={<TableSkeleton rows={4} cols={3} />} isEmpty={(d) => !d.items.length} empty={<Empty icon="sparkle" title="admin.creators.empty" />}>
        {(d) => (
          <div className="adm-table-pad">
            <DataTable
              rows={d.items}
              rowKey={(a) => a.accountId}
              columns={[
                { key: "account", header: t("admin.col.account"), render: (a) => <Link to={`/accounts?id=${a.accountId}`}>{a.username ? `@${a.username}` : a.accountId}</Link> },
                { key: "applied", header: t("admin.creators.applied"), render: (a) => short(a.appliedAt) },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (a) => (
                    <span className="row" style={{ gap: 6 }}>
                      <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: a.accountId, approve: true })}>{t("admin.approve")}</Button>
                      <ConfirmButton size="sm" variant="secondary" disabled={decide.isPending} label={t("admin.reject")} title={t("admin.confirm.rejectCreator.title")} text={t("admin.confirm.rejectCreator.text")} onConfirm={() => decide.mutate({ id: a.accountId, approve: false })} />
                    </span>
                  ),
                },
              ]}
            />
          </div>
        )}
      </QueryView>
    </>
  );
}

/** Approved members can be removed, removed ones reinstated; both need a reason (audit log). */
function Members({ status }: { status: "approved" | "suspended" }) {
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const qc = useQueryClient();
  const list = usePaged(["creator-members", status], (cursor) => adminApi<Page<CreatorMember>>("/creators", { query: { status, cursor } }));
  const [target, setTarget] = useState<CreatorMember | null>(null);
  const action = status === "approved" ? "suspend" : "reinstate";
  const act = useMutation({
    mutationFn: (v: { id: string; reason: string }) => adminApi(`/creators/${v.id}/${action}`, { method: "POST", body: { reason: v.reason } }),
    onSuccess: () => {
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ["creator-members"] });
    },
  });
  return (
    <>
      <PagedView query={list} skeleton={<TableSkeleton rows={4} cols={4} />} empty={<Empty icon="sparkle" title={`admin.creators.empty.${status}`} />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(m) => m.accountId}
              columns={[
                { key: "account", header: t("admin.col.account"), render: (m) => <Link to={`/accounts?id=${m.accountId}`}>{m.username ? `@${m.username}` : m.accountId}</Link> },
                { key: "decided", header: t("admin.creators.decided"), render: (m) => (m.decidedAt ? short(m.decidedAt) : "") },
                { key: "note", header: t("admin.creators.reason"), render: (m) => m.note ?? "" },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (m) => (
                    <Button size="sm" className="adm-btn" variant={action === "suspend" ? "secondary" : "primary"} onClick={() => { act.reset(); setTarget(m); }}>
                      {t(`admin.creators.${action}`)}
                    </Button>
                  ),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      {target ? (
        <Confirm
          title={t(`admin.creators.${action}`)}
          text={t(`admin.creators.${action}.text`)}
          confirmLabel={t(`admin.creators.${action}`)}
          field={{ label: t("admin.creators.reason") }}
          pending={act.isPending}
          error={act.error}
          onConfirm={(_, reason) => act.mutate({ id: target.accountId, reason })}
          onClose={() => setTarget(null)}
        />
      ) : null}
    </>
  );
}
