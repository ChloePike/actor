import { AI_LABELS, REPORT_REASONS, type AdminAppealView, type ModerationBlockView, type Page, type ReportView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Chip, DataTable, SearchField, Tag } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Confirm } from "../components/Confirm.tsx";
import { ReportPanel } from "../components/ReportPanel.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { dateTime } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { useSession } from "../lib/session.tsx";

const REASONS = new Set<string>(REPORT_REASONS);
const BLOCK_SUBJECTS = new Set(["post", "comment", "character", "media"]);

export default function Moderation() {
  const { tab } = useParams();
  return tab === "blocks" ? <Blocks /> : tab === "appeals" ? <Appeals /> : <Queue />;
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

const LABELS = new Set<string>(AI_LABELS);
const APPEAL_STATUSES = ["open", "upheld", "reversed"] as const;
const SUBJECTS = new Set(["post", "account", "story", "episode", "message", "comment", "sound", "group", "series", "media", "answer", "character"]);

/** Board AdminModAppeal: appeals per status, newest first; staff reverse or uphold an open one with a note. */
function Appeals() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const me = useSession().account;
  const [params, setParams] = useSearchParams();
  const status = (APPEAL_STATUSES as readonly string[]).includes(params.get("status") ?? "") ? (params.get("status") as (typeof APPEAL_STATUSES)[number]) : "open";
  const accountInput = params.get("account") ?? "";
  const account = useDebounced(accountInput.trim());
  const list = usePaged(["appeals", status, account], (cursor) => adminApi<Page<AdminAppealView>>("/appeals", { query: { status, account: account || undefined, cursor } }));
  const [acting, setActing] = useState<{ appeal: AdminAppealView; outcome: "upheld" | "reversed" } | null>(null);
  const decide = useMutation({
    mutationFn: (v: { id: string; outcome: "upheld" | "reversed"; note: string }) => adminApi(`/appeals/${v.id}`, { method: "POST", body: { outcome: v.outcome, note: v.note || undefined } }),
    onSuccess: () => {
      setActing(null);
      void qc.invalidateQueries({ queryKey: ["appeals"] });
    },
  });
  const setParam = (key: "status" | "account", value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const reason = (r: string) => (REASONS.has(r) ? t(`report.reason.${r as (typeof REPORT_REASONS)[number]}`) : LABELS.has(r) ? t(`moderation.label.${r as (typeof AI_LABELS)[number]}`) : r);
  const decision = (d: AdminAppealView["decision"]) => {
    const what = d.subject && SUBJECTS.has(d.subject) ? `${t(`admin.penalty.kind.${d.kind}`)} · ${t(`admin.subject.${d.subject}` as MessageKey)}` : t(`admin.penalty.kind.${d.kind}`);
    const by = d.actorId ? null : t(d.kind === "takedown" ? "admin.appeals.ai" : "admin.appeals.auto");
    return [by, what, reason(d.reason)].filter(Boolean).join(" · ");
  };
  const name = (a: AdminAppealView) => (a.account.username ? `@${a.account.username}` : a.account.id);
  return (
    <>
      <PageHeader />
      <div className="adm-toolbar">
        <SearchField placeholder={t("admin.appeals.search")} value={accountInput} onChange={(v) => setParam("account", v)} />
        {APPEAL_STATUSES.map((s) => (
          <Chip key={s} selected={status === s} onClick={() => setParam("status", s === "open" ? "" : s)}>{t(`admin.appeals.status.${s}`)}</Chip>
        ))}
      </div>
      <PagedView query={list} skeleton={<TableSkeleton rows={5} cols={6} />} empty={<Empty icon="shield" title="admin.appeals.empty" />}>
        {(items) => (
          <div className="adm-table-pad">
            <DataTable
              rows={items}
              rowKey={(a) => a.id}
              columns={[
                { key: "created", header: t("admin.appeals.submitted"), render: (a) => dateTime(a.createdAt, locale) },
                { key: "account", header: t("admin.col.account"), render: (a) => <Link to={`/accounts?id=${a.account.id}`}>{name(a)}</Link> },
                { key: "decision", header: t("admin.appeals.decision"), render: (a) => <span className="adm-ellipsis" style={{ display: "block", maxWidth: 260 }}>{decision(a.decision)}</span> },
                { key: "text", header: t("admin.appeals.text"), render: (a) => <span className="adm-ellipsis" style={{ display: "block", maxWidth: 360 }} title={a.text}>{a.text}</span> },
                { key: "status", header: t("admin.appeals.status"), render: (a) => <Tag>{t(`admin.appeals.status.${a.status}`)}</Tag> },
                {
                  key: "actions",
                  header: t("admin.appeals.actions"),
                  render: (a) =>
                    a.status !== "open" ? (
                      <span className="muted" title={a.note ?? undefined}>{a.decidedBy ? (a.decidedBy.username ? `@${a.decidedBy.username}` : a.decidedBy.id) : "—"}</span>
                    ) : a.decision.actorId === me?.id ? (
                      <span className="muted">{t("admin.appeals.own")}</span>
                    ) : (
                      <span className="row" style={{ gap: 8 }}>
                        <Button size="sm" onClick={() => setActing({ appeal: a, outcome: "reversed" })}>{t("admin.appeals.reverse")}</Button>
                        <Button size="sm" variant="secondary" className="adm-btn" onClick={() => setActing({ appeal: a, outcome: "upheld" })}>{t("admin.appeals.uphold")}</Button>
                      </span>
                    ),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      {acting ? (
        <Confirm
          title={t(acting.outcome === "reversed" ? "admin.appeals.reverseTitle" : "admin.appeals.upholdTitle", { name: name(acting.appeal) })}
          text={t(acting.outcome === "reversed" ? "admin.appeals.reverseText" : "admin.appeals.upholdText")}
          confirmLabel={t(acting.outcome === "reversed" ? "admin.appeals.reverse" : "admin.appeals.uphold")}
          withNote
          pending={decide.isPending}
          error={decide.error}
          onConfirm={(note) => decide.mutate({ id: acting.appeal.id, outcome: acting.outcome, note })}
          onClose={() => {
            setActing(null);
            decide.reset();
          }}
        />
      ) : null}
    </>
  );
}
