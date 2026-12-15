import type { AuditEntryView, Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { DataTable, SearchField } from "@app/ui";
import { Link, useSearchParams } from "react-router";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";

const LIMIT = 50;

/** Read-only: every staff change, newest first, filtered by who did it and what kind of change. */
export default function Audit() {
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const actorInput = params.get("actor") ?? "";
  const actionInput = params.get("action") ?? "";
  const actor = useDebounced(actorInput.trim());
  const action = useDebounced(actionInput.trim());
  const list = usePaged(["audit", actor, action], (cursor) => adminApi<Page<AuditEntryView>>("/audit", { query: { actor, action, cursor, limit: LIMIT } }));
  const setFilter = (key: "actor" | "action", value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHeader />
      <div className="adm-toolbar">
        <SearchField placeholder={t("admin.audit.actor")} value={actorInput} onChange={(v) => setFilter("actor", v)} />
        <SearchField placeholder={t("admin.audit.action")} value={actionInput} onChange={(v) => setFilter("action", v)} />
      </div>
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="shield" title="admin.audit.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(e) => e.id}
              columns={[
                { key: "created", header: t("admin.col.created"), render: (e) => short(e.createdAt) },
                { key: "actor", header: t("admin.col.actor"), render: (e) => <Link to={`/accounts?id=${e.actorId}`}>{e.actorUsername ? `@${e.actorUsername}` : e.actorId}</Link> },
                { key: "action", header: t("admin.col.action"), render: (e) => <span className="adm-mono">{e.action}</span> },
                { key: "target", header: t("admin.col.target"), render: (e) => <span className="adm-mono">{e.target ?? ""}</span> },
                { key: "detail", header: t("admin.col.detail"), render: (e) => (e.detail && e.detail !== "null" ? <span className="adm-mono">{e.detail}</span> : null) },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
