import type { AdminPayoutView, PayoutStats, PayoutStatus } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Stat } from "../components/Charts.tsx";
import { Confirm } from "../components/Confirm.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { money, useShortDate } from "../lib/format.ts";
import { idPage, usePaged } from "../lib/paged.ts";
import { Badge, Button, Points, Table, RowActions, SegmentedControl } from "../ui/index.ts";

const STATUSES: PayoutStatus[] = ["requested", "approved", "processing", "sent", "rejected", "failed"];
type Action = "approve" | "reject" | "sent" | "failed";
/**
 * approve / reject review a request. Approved payouts are sent from the treasury outside the app; sent records the
 * transaction hash, failed returns the points.
 */
const ACTIONS: Partial<Record<PayoutStatus, Action[]>> = { requested: ["approve", "reject"], approved: ["sent", "failed"], processing: ["sent", "failed"] };
const LIMIT = 50;

/** Board AdminPayouts header: this month's tips, paid messages and platform cut in points, payouts in USD */
function PayoutStatCards() {
  const t = useT();
  const locale = useLocale();
  const s = useQuery({ queryKey: ["payouts-stats"], queryFn: () => adminApi<PayoutStats>("/payouts/stats") }).data;
  if (!s) return null;
  const pts = (n: number) => <Points value={n.toLocaleString(locale)} label={t("common.points")} />;
  return (
    <div className="adm-stats">
      <Stat label={t("admin.payouts.stat.tips")} value={pts(s.tips)} />
      <Stat label={t("admin.payouts.stat.messages")} value={pts(s.messages)} />
      <Stat label={t("admin.payouts.stat.cut")} value={pts(s.cut)} note={s.cutPct === null ? undefined : `${Math.round(s.cutPct * 100)}%`} />
      <Stat label={t("admin.payouts.stat.pending")} value={money(s.pendingMinor, "USD", locale)} note={t("admin.stat.count", { n: s.pending })} />
      <Stat label={t("admin.payouts.stat.sent")} value={money(s.sentMinor, "USD", locale)} />
    </div>
  );
}

export default function Payouts() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const short = useShortDate();
  const status = STATUSES.find((s) => s === params.get("status")) ?? "requested";
  const list = usePaged(["payouts", status], (after) => idPage(adminApi<{ items: AdminPayoutView[] }>("/payouts", { query: { status, after, limit: LIMIT } }), LIMIT));
  const [pending, setPending] = useState<{ payout: AdminPayoutView; action: Action } | null>(null);
  const act = useMutation({
    mutationFn: (v: { id: string; action: Action; note: string; txHash: string }) => adminApi(`/payouts/${v.id}`, { method: "POST", body: { action: v.action, note: v.note || undefined, txHash: v.txHash || undefined } }),
    onSuccess: () => {
      setPending(null);
      void qc.invalidateQueries({ queryKey: ["payouts"] });
      void qc.invalidateQueries({ queryKey: ["payouts-stats"] });
    },
  });

  return (
    <>
      <PageHeader />
      <PayoutStatCards />
      <div className="adm-toolbar">
        <SegmentedControl value={status} onChange={(s) => setParams({ status: s }, { replace: true })} items={STATUSES.map((s) => ({ key: s, label: t(`admin.payout.status.${s}`) }))} />
      </div>
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="payouts" title="admin.payouts.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <Table
              rows={rows}
              rowKey={(p) => p.id}
              columns={[
                { key: "account", header: t("admin.col.account"), render: (p) => <Link to={`/accounts?id=${p.accountId}`}>{p.username ? `@${p.username}` : p.accountId}</Link> },
                { key: "points", header: t("common.points"), align: "end", render: (p) => <Points value={p.points.toLocaleString(locale)} label={t("common.points")} /> },
                { key: "amount", header: t("admin.col.amount"), align: "end", render: (p) => money(p.amountMinor, p.currency, locale) },
                { key: "fee", header: t("admin.payout.fee"), align: "end", render: (p) => money(p.feeMinor, p.currency, locale) },
                {
                  key: "destination",
                  header: t("admin.payout.destination"),
                  render: (p) => p.network && p.address ? (
                    <span className="stack" style={{ gap: 2 }}>
                      <span>{`${p.token} \u00b7 ${p.network}`}</span>
                      <span className="adm-mono" style={{ fontSize: 12, wordBreak: "break-all" }}>{p.address}</span>
                    </span>
                  ) : "",
                },
                { key: "created", header: t("admin.col.created"), render: (p) => short(p.createdAt) },
                { key: "status", header: t("admin.col.status"), render: (p) => <Badge tone={p.status === "failed" ? "warning" : "neutral"}>{t(`admin.payout.status.${p.status}`)}</Badge> },
                {
                  key: "tx",
                  header: t("admin.payout.tx"),
                  render: (p) => (p.txHash ? (p.explorerUrl ? <a className="adm-mono" style={{ fontSize: 12 }} href={p.explorerUrl} target="_blank" rel="noreferrer">{`${p.txHash.slice(0, 10)}\u2026`}</a> : <span className="adm-mono" style={{ fontSize: 12 }}>{`${p.txHash.slice(0, 10)}\u2026`}</span>) : ""),
                },
                { key: "note", header: t("admin.note"), render: (p) => p.note ?? "" },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (p) => (
                    <RowActions>
                      {(ACTIONS[p.status] ?? []).map((a) => (
                        <Button key={a} size="sm" variant={a === "approve" || a === "sent" ? "primary" : "secondary"} onClick={() => { act.reset(); setPending({ payout: p, action: a }); }}>
                          {t(`admin.payout.action.${a}`)}
                        </Button>
                      ))}
                    </RowActions>
                  ),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      {pending ? (
        <Confirm
          title={t(`admin.payout.action.${pending.action}`)}
          text={t(`admin.payout.confirm.${pending.action}`, { amount: money(pending.payout.amountMinor - pending.payout.feeMinor, pending.payout.currency, locale), token: pending.payout.token ?? "", network: pending.payout.network ?? "", address: pending.payout.address ?? "" })}
          confirmLabel={t(`admin.payout.action.${pending.action}`)}
          withNote={pending.action !== "approve"}
          field={pending.action === "sent" ? { label: t("admin.payout.txHash") } : undefined}
          pending={act.isPending}
          error={act.error}
          onConfirm={(note, txHash) => act.mutate({ id: pending.payout.id, action: pending.action, note, txHash })}
          onClose={() => setPending(null)}
        />
      ) : null}
    </>
  );
}
