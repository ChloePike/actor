import { REPORT_REASONS, type ModerationBlockView, type Page, type ReportView } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { DataTable } from "@app/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router";
import { ReportPanel } from "../components/ReportPanel.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { dateTime } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";

const REASONS = new Set<string>(REPORT_REASONS);
const BLOCK_SUBJECTS = new Set(["post", "comment", "character", "media"]);

export default function Moderation() {
  const { tab } = useParams();
  return tab === "blocks" ? <Blocks /> : <Queue />;
}

/** Open reports, oldest first: user reports and AI scan blocks (which arrive already taken down). */
function Queue() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const list = usePaged(["reports"], (cursor) => adminApi<Page<ReportView>>("/reports", { query: { cursor, limit: 30 } }));
  const selected = params.get("id");
  const open = list.items?.find((r) => r.id === selected) ?? null;
  const select = (id: string | null) => setParams(id ? { id } : {}, { replace: true });
  const reason = (r: ReportView) => (REASONS.has(r.reason) ? t(`report.reason.${r.reason as (typeof REPORT_REASONS)[number]}`) : r.reason);
  return (
    <div className={open ? "adm-split adm-split--open" : "adm-split"}>
      <div>
        <PageHeader />
        <PagedView query={list} skeleton={<TableSkeleton rows={5} cols={5} />} empty={<Empty icon="shield" title="admin.moderation.empty" text="admin.moderation.emptyText" />}>
          {(items) => (
            <div className="adm-table-pad" style={{ marginTop: 16 }}>
              <DataTable
                rows={items}
                rowKey={(r) => r.id}
                selected={selected}
                onRowClick={(r) => select(r.id)}
                columns={[
                  { key: "subject", header: t("admin.report.subject"), render: (r) => t(`admin.subject.${r.subject}`) },
                  { key: "account", header: t("admin.col.account"), render: (r) => (r.target?.author ? (r.target.author.username ? `@${r.target.author.username}` : r.target.author.id) : "—") },
                  { key: "reason", header: t("admin.report.reason"), render: (r) => <span className="adm-ellipsis" style={{ display: "block", maxWidth: 280 }}>{reason(r)}</span> },
                  { key: "source", header: t("admin.report.source"), render: (r) => t(r.reporterId ? "admin.report.byUser" : "admin.report.byAi") },
                  { key: "created", header: t("admin.col.time"), render: (r) => dateTime(r.createdAt, locale) },
                ]}
              />
            </div>
          )}
        </PagedView>
      </div>
      {open ? (
        <div className="adm-split__panel">
          <ReportPanel
            key={open.id}
            report={open}
            reason={reason(open)}
            onClose={() => select(null)}
            onDone={(resolved) => {
              if (resolved) select(null);
              void qc.invalidateQueries({ queryKey: ["reports"] });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

/** Uploads the AI scan blocked, newest first (read-only; restoring happens from the report queue). */
function Blocks() {
  const t = useT();
  const locale = useLocale();
  const list = usePaged(["moderation-blocks"], (cursor) => adminApi<Page<ModerationBlockView>>("/moderation/blocks", { query: { cursor, limit: 50 } }));
  return (
    <>
      <PageHeader />
      <PagedView query={list} skeleton={<TableSkeleton rows={5} cols={4} />} empty={<Empty icon="shield" title="admin.blocks.empty" />}>
        {(items) => (
          <div className="adm-table-pad" style={{ marginTop: 16 }}>
            <DataTable
              rows={items}
              rowKey={(b) => b.id}
              columns={[
                { key: "created", header: t("admin.col.time"), render: (b) => dateTime(b.created_at, locale) },
                { key: "account", header: t("admin.col.account"), render: (b) => (b.owner_id ? <Link to={`/accounts?id=${b.owner_id}`} className="adm-mono">{b.owner_id}</Link> : "—") },
                { key: "subject", header: t("admin.report.subject"), render: (b) => (BLOCK_SUBJECTS.has(b.subject) ? t(`admin.blocks.subject.${b.subject as "post" | "comment" | "character" | "media"}`) : b.subject) },
                { key: "labels", header: t("admin.blocks.labels"), render: (b) => b.labels.join(", ") || "—" },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
