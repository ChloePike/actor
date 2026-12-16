import { AI_LABELS, BLOCK_STATUSES, REPORT_REASONS, type AdminAppealView, type DoneReportView, type ModerationBlockView, type Page, type ReportView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, Chip, DataTable, SearchField, Tag, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Confirm } from "../components/Confirm.tsx";
import { MODERATION_SECTIONS, RuleSections } from "../components/Rules.tsx";
import { confidence, ReportPanel } from "../components/ReportPanel.tsx";
import { PageHeader, useModerationCounts } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useConfigValues, useSaveConfig } from "../lib/config.ts";
import { useDebounced } from "../lib/debounce.ts";
import { useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { useCan, useSession } from "../lib/session.tsx";

const REASONS = new Set<string>(REPORT_REASONS);
const BLOCK_SUBJECTS = new Set(["post", "comment", "character", "media", "answer"]);

export default function Moderation() {
  const { tab } = useParams();
  return tab === "settings" ? <Settings /> : tab === "blocks" ? <Blocks /> : tab === "appeals" ? <Appeals /> : tab === "done" ? <Done /> : <Queue />;
}

/** Everything that decides what gets checked, in one place (config role) */
function Settings() {
  const t = useT();
  return (
    <>
      <PageHeader meta={<span className="muted">{t("admin.moderation.settings.hint")}</span>} />
      <RuleSections sections={MODERATION_SECTIONS} intro={(s) => <p className="muted">{t(`admin.rules.intro.${s}` as MessageKey)}</p>} />
      <Thresholds onClose={() => undefined} />
    </>
  );
}

/** Header meta: how many items of this tab wait for staff */
function Pending({ of }: { of: "reports" | "blocks" | "appeals" }) {
  const t = useT();
  const n = useModerationCounts()?.[of];
  return n ? <>{t("admin.moderation.pending", { n })}</> : null;
}

const invalidateCounts = (qc: ReturnType<typeof useQueryClient>) => void qc.invalidateQueries({ queryKey: ["moderation-counts"] });

/** Open reports, oldest first: user reports and AI scan blocks (which arrive already taken down). */
function Queue() {
  const t = useT();
  const short = useShortDate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const filter = params.get("reason") ?? "";
  const qInput = params.get("q") ?? "";
  const q = useDebounced(qInput.trim());
  const list = usePaged(["reports", filter, q], (cursor) => adminApi<Page<ReportView>>("/reports", { query: { cursor, limit: 30, reason: filter || undefined, q: q || undefined } }));
  const selected = params.get("id");
  const open = list.items?.find((r) => r.id === selected) ?? null;
  const setParam = (key: "id" | "reason" | "q", value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== "id") next.delete("id");
    setParams(next, { replace: true });
  };
  const select = (id: string | null) => setParam("id", id);
  const reason = (r: ReportView) => (REASONS.has(r.reason) ? t(`report.reason.${r.reason as (typeof REPORT_REASONS)[number]}`) : LABELS.has(r.reason) ? t(`moderation.label.${r.reason as (typeof AI_LABELS)[number]}`) : r.reason);
  return (
    <div className={open ? "adm-split adm-split--open" : "adm-split"}>
      <div>
        <PageHeader meta={<Pending of="reports" />} />
        <div className="adm-toolbar">
          <SearchField placeholder={t("admin.report.search")} value={qInput} onChange={(v) => setParam("q", v)} />
          <Chip selected={!filter} onClick={() => setParam("reason", null)}>{t("admin.report.all")}</Chip>
          <Chip selected={filter === "ai"} onClick={() => setParam("reason", "ai")}>{t("admin.report.byAi")}</Chip>
          {REPORT_REASONS.map((r) => (
            <Chip key={r} selected={filter === r} onClick={() => setParam("reason", r)}>{t(`report.reason.${r}`)}</Chip>
          ))}
        </div>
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
                  { key: "reason", header: t("admin.report.reason"), render: (r) => <span className="adm-ellipsis" style={{ display: "block", maxWidth: 280 }}>{reason(r)}{r.openCount > 1 ? <span className="muted"> {t("admin.report.times", { n: r.openCount })}</span> : null}</span> },
                  { key: "source", header: t("admin.report.source"), render: (r) => t(r.reporterId ? "admin.report.byUser" : "admin.report.byAi") },
                  { key: "created", header: t("admin.col.time"), render: (r) => short(r.createdAt) },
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
              void qc.invalidateQueries({ queryKey: ["reports-done"] });
              invalidateCounts(qc);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

const BLOCK_FILTERS = [...BLOCK_STATUSES, "all"] as const;
type BlockFilter = (typeof BLOCK_FILTERS)[number];

/**
 * Board AdminModAi: what the AI scan blocked, pending review first. Staff open the held file (a short-lived link to the
 * quarantine) or the blocked text, then confirm the block or release the item.
 */
function Blocks() {
  const t = useT();
  const short = useShortDate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const status = (BLOCK_FILTERS as readonly string[]).includes(params.get("status") ?? "") ? (params.get("status") as BlockFilter) : "pending";
  const labelFilter = LABELS.has(params.get("label") ?? "") ? params.get("label")! : "";
  const setParam = (key: "status" | "label", value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const canConfig = useCan("config");
  const [thresholds, setThresholds] = useState(false);
  const list = usePaged(["moderation-blocks", status, labelFilter], (cursor) => adminApi<Page<ModerationBlockView>>("/moderation/blocks", { query: { status, label: labelFilter || undefined, cursor, limit: 50 } }));
  const [acting, setActing] = useState<{ id: string; action: "confirm" | "overturn" } | null>(null);
  const review = useMutation({
    mutationFn: (v: { id: string; action: "confirm" | "overturn" }) => adminApi(`/moderation/blocks/${v.id}`, { method: "POST", body: { action: v.action } }),
    onSuccess: () => {
      setActing(null);
      void qc.invalidateQueries({ queryKey: ["moderation-blocks"] });
      invalidateCounts(qc);
    },
  });
  const label = (l: string) => (LABELS.has(l) ? t(`moderation.label.${l as (typeof AI_LABELS)[number]}`) : l);
  return (
    <>
      <PageHeader meta={<Pending of="blocks" />}>
        {canConfig ? <Button size="sm" variant="secondary" className="adm-btn" onClick={() => setThresholds((x) => !x)}>{t("admin.blocks.thresholds")}</Button> : null}
      </PageHeader>
      {thresholds ? <Thresholds onClose={() => setThresholds(false)} /> : null}
      <div className="adm-toolbar">
        {BLOCK_FILTERS.map((s) => (
          <Chip key={s} selected={status === s} onClick={() => setParam("status", s === "pending" ? null : s)}>{t(`admin.blocks.status.${s}`)}</Chip>
        ))}
      </div>
      <div className="adm-toolbar">
        <Chip selected={!labelFilter} onClick={() => setParam("label", null)}>{t("admin.blocks.allLabels")}</Chip>
        {AI_LABELS.map((l) => (
          <Chip key={l} selected={labelFilter === l} onClick={() => setParam("label", l)}>{label(l)}</Chip>
        ))}
      </div>
      <PagedView query={list} skeleton={<TableSkeleton rows={5} cols={6} />} empty={<Empty icon="shield" title={status === "pending" ? "admin.blocks.emptyPending" : "admin.blocks.empty"} />}>
        {(items) => (
          <div className="adm-table-pad">
            <DataTable
              rows={items}
              rowKey={(b) => b.id}
              columns={[
                { key: "created", header: t("admin.col.time"), render: (b) => short(b.created_at) },
                { key: "account", header: t("admin.col.account"), render: (b) => (b.owner_id ? <Link to={`/accounts?id=${b.owner_id}`} className="adm-mono">{b.owner_id}</Link> : "—") },
                {
                  key: "subject",
                  header: t("admin.report.subject"),
                  render: (b) => (
                    <span className="adm-ellipsis" style={{ display: "block", maxWidth: 280 }} title={b.excerpt ?? undefined}>
                      {BLOCK_SUBJECTS.has(b.subject) ? t(`admin.blocks.subject.${b.subject as "post" | "comment" | "character" | "media" | "answer"}`) : b.subject}
                      {b.excerpt ? <span className="muted"> · {b.excerpt}</span> : null}
                    </span>
                  ),
                },
                { key: "labels", header: t("admin.blocks.labels"), render: (b) => b.labels.map(label).join(", ") || "—" },
                { key: "confidence", header: t("admin.blocks.confidence"), render: (b) => confidence(b.labels, b.scores) },
                { key: "status", header: t("admin.blocks.result"), render: (b) => <Tag>{t(`admin.blocks.status.${b.status ?? "none"}`)}</Tag> },
                {
                  key: "actions",
                  header: t("admin.blocks.actions"),
                  render: (b) => (
                    <span className="row" style={{ gap: 12 }}>
                      {b.preview_url ? <a href={b.preview_url} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>{t("admin.blocks.view")}</a> : null}
                      {b.status === "pending" ? (
                        <>
                          <Button size="sm" onClick={() => setActing({ id: b.id, action: "overturn" })}>{t("admin.blocks.overturn")}</Button>
                          <Button size="sm" variant="secondary" className="adm-btn" onClick={() => setActing({ id: b.id, action: "confirm" })}>{t("admin.blocks.confirm")}</Button>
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
      {acting ? (
        <Confirm
          title={t(acting.action === "overturn" ? "admin.blocks.overturnTitle" : "admin.blocks.confirmTitle")}
          text={t(acting.action === "overturn" ? "admin.blocks.overturnText" : "admin.blocks.confirmText")}
          confirmLabel={t(acting.action === "overturn" ? "admin.blocks.overturn" : "admin.blocks.confirm")}
          pending={review.isPending}
          error={review.error}
          onConfirm={() => review.mutate(acting)}
          onClose={() => {
            setActing(null);
            review.reset();
          }}
        />
      ) : null}
    </>
  );
}

const LABELS = new Set<string>(AI_LABELS);

/** Editor for moderation.thresholds: the confidence from which each AI label blocks (config role) */
function Thresholds({ onClose }: { onClose: () => void }) {
  const t = useT();
  const q = useConfigValues<{ "moderation.thresholds": Record<string, number> }>(["moderation.thresholds"]);
  const save = useSaveConfig(onClose);
  const [draft, setDraft] = useState<Record<string, string>>({});
  return (
    <section className="adm-section">
      <h2>{t("admin.blocks.thresholds")}</h2>
      <p className="muted">{t("admin.blocks.thresholdsHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={4} cols={2} />}>
        {(v) => {
          const current = v["moderation.thresholds"];
          const keys = Object.keys(current);
          const value = (k: string) => draft[k] ?? String(current[k]);
          const ok = keys.every((k) => value(k).trim() !== "" && Number(value(k)) >= 0 && Number(value(k)) <= 1);
          return (
            <>
              <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
                {keys.map((k) => (
                  <span key={k} className="adm-num">
                    <TextField label={LABELS.has(k) ? t(`moderation.label.${k as (typeof AI_LABELS)[number]}`) : k} inputMode="text" value={value(k)} onChange={(x) => setDraft({ ...draft, [k]: x })} />
                  </span>
                ))}
              </div>
              <div className="row" style={{ gap: 8, marginTop: 12 }}>
                <Button size="sm" disabled={!ok || save.isPending || !Object.keys(draft).length} onClick={() => save.mutate({ key: "moderation.thresholds", value: Object.fromEntries(keys.map((k) => [k, Number(value(k))])) })}>{t("common.save")}</Button>
                <Button size="sm" variant="secondary" className="adm-btn" onClick={onClose}>{t("common.cancel")}</Button>
              </div>
              <ErrorLine error={save.error} />
            </>
          );
        }}
      </QueryView>
    </section>
  );
}
const APPEAL_STATUSES = ["open", "upheld", "reversed"] as const;
const SUBJECTS = new Set(["post", "account", "story", "episode", "message", "comment", "sound", "group", "series", "media", "answer", "character"]);

/** Board AdminModAppeal: appeals per status, newest first; staff reverse or uphold an open one with a note. */
function Appeals() {
  const t = useT();
  const short = useShortDate();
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
      invalidateCounts(qc);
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
      <PageHeader meta={<Pending of="appeals" />} />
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
                { key: "created", header: t("admin.appeals.submitted"), render: (a) => short(a.createdAt) },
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

const DONE_STATUSES = ["all", "actioned", "dismissed"] as const;

/** Board AdminModDone: closed reports, latest closed first, with who closed them and whether the reporter was told. */
function Done() {
  const t = useT();
  const short = useShortDate();
  const [params, setParams] = useSearchParams();
  const status = (DONE_STATUSES as readonly string[]).includes(params.get("status") ?? "") ? (params.get("status") as (typeof DONE_STATUSES)[number]) : "all";
  const list = usePaged(["reports-done", status], (cursor) => adminApi<Page<DoneReportView>>("/reports/done", { query: { status, cursor, limit: 50 } }));
  const handle = (a: { id: string; username: string | null }) => (a.username ? `@${a.username}` : a.id);
  return (
    <>
      <PageHeader />
      <div className="adm-toolbar">
        {DONE_STATUSES.map((s) => (
          <Chip key={s} selected={status === s} onClick={() => setParams(s === "all" ? {} : { status: s }, { replace: true })}>{t(`admin.done.status.${s}`)}</Chip>
        ))}
      </div>
      <PagedView query={list} skeleton={<TableSkeleton rows={5} cols={6} />} empty={<Empty icon="shield" title="admin.done.empty" />}>
        {(items) => (
          <div className="adm-table-pad">
            <DataTable
              rows={items}
              rowKey={(r) => r.id}
              columns={[
                { key: "time", header: t("admin.col.time"), render: (r) => short(r.resolvedAt ?? r.createdAt) },
                { key: "subject", header: t("admin.report.subject"), render: (r) => t(`admin.subject.${r.subject}`) },
                { key: "account", header: t("admin.col.account"), render: (r) => (r.target?.author ? <Link to={`/accounts?id=${r.target.author.id}`}>{handle(r.target.author)}</Link> : "—") },
                { key: "outcome", header: t("admin.done.outcome"), render: (r) => <Tag>{t(`admin.done.status.${r.status}`)}</Tag> },
                { key: "by", header: t("admin.done.by"), render: (r) => (r.resolvedBy ? handle(r.resolvedBy) : t("admin.done.system")) },
                { key: "notified", header: t("admin.done.notified"), render: (r) => (r.reporterId ? t("admin.done.reporter") : "—") },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
