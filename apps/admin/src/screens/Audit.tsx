import { AUDIT_CATEGORIES, type AuditCategory, type AuditEntryView, type Page } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi, adminDownload } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { Button, Chip, SearchInput, Table, SegmentedControl } from "../ui/index.ts";

const LIMIT = 50;

/** A recorded change `{ from, to, ... }` as two printable values; other details show whole in "after" */
function change(detail: string | null): { from: string; to: string } | null {
  if (!detail) return null;
  try {
    const d: unknown = JSON.parse(detail);
    if (d && typeof d === "object" && "from" in d && "to" in d) {
      const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
      return { from: show(d.from), to: show(d.to) };
    }
  } catch {
    // Not JSON: shown as is
  }
  return null;
}

/** Read-only: every staff change, newest first, filtered by who did it and what kind of change. */
export default function Audit() {
  const t = useT();
  // Known codes read as a sentence; a code without a name (a new action) shows as recorded
  const actionName = (code: string) => {
    const key = `admin.audit.act.${code}` as MessageKey;
    const name = t(key);
    return name === key ? code : name;
  };
  const short = useShortDate();
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const actorInput = params.get("actor") ?? "";
  const actionInput = params.get("action") ?? "";
  const target = params.get("target") ?? "";
  const category = (Object.keys(AUDIT_CATEGORIES) as AuditCategory[]).find((k) => k === params.get("category"));
  const actor = useDebounced(actorInput.trim());
  const action = useDebounced(actionInput.trim());
  const filters = { actor, action, category, target: target || undefined };
  const list = usePaged(["audit", actor, action, category, target], (cursor) => adminApi<Page<AuditEntryView>>("/audit", { query: { ...filters, cursor, limit: LIMIT } }));
  const exporting = useMutation({ mutationFn: () => adminDownload("/audit/export", filters, "audit.csv") });
  const setFilter = (key: "actor" | "action" | "category" | "target", value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHeader />
      <div className="adm-toolbar">
        <SearchInput placeholder={t("admin.audit.actor")} value={actorInput} onChange={(v) => setFilter("actor", v)} />
        <SearchInput placeholder={t("admin.audit.action")} value={actionInput} onChange={(v) => setFilter("action", v)} />
        <SegmentedControl
          value={category || "all"}
          onChange={(k) => setFilter("category", k === "all" ? "" : k)}
          items={[{ key: "all", label: t("admin.filter.all") }, ...(Object.keys(AUDIT_CATEGORIES) as AuditCategory[]).map((k) => ({ key: k as string, label: t(`admin.audit.category.${k}`) }))]}
        />
        <Button size="sm" variant="secondary" disabled={exporting.isPending} onClick={() => exporting.mutate()}>{t("admin.export.open")}</Button>
        {target ? <Chip selected onClick={() => setFilter("target", "")}>{`${t("admin.col.target")}: ${target} \u00d7`}</Chip> : null}
      </div>
      <ErrorLine error={exporting.error} />
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="moderation" title="admin.audit.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <Table
              rows={rows}
              rowKey={(e) => e.id}
              columns={[
                { key: "created", header: t("admin.col.created"), render: (e) => short(e.createdAt) },
                { key: "actor", header: t("admin.col.actor"), render: (e) => <Link to={`/accounts?id=${e.actorId}`}>{e.actorUsername ? `@${e.actorUsername}` : e.actorId}</Link> },
                { key: "action", header: t("admin.col.action"), render: (e) => <span title={e.action}>{actionName(e.action)}</span> },
                { key: "target", header: t("admin.col.target"), render: (e) => <span className="adm-mono">{e.target ?? ""}</span> },
                { key: "before", header: t("admin.audit.before"), render: (e) => { const d = change(e.detail); return d ? <span className="adm-mono">{d.from}</span> : null; } },
                { key: "after", header: t("admin.audit.after"), render: (e) => { const d = change(e.detail); return d ? <span className="adm-mono">{d.to}</span> : e.detail && e.detail !== "null" ? <span className="adm-mono">{e.detail}</span> : null; } },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
