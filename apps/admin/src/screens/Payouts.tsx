import type { AdminPayoutView, PayoutStatus } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Chip, DataTable, Points, Tag } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Confirm } from "../components/Confirm.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { dateTime, money } from "../lib/format.ts";
import { idPage, usePaged } from "../lib/paged.ts";

const STATUSES: PayoutStatus[] = ["requested", "approved", "processing", "paid", "rejected", "failed"];
type Action = "approve" | "reject" | "paid" | "failed";
/** approve / reject review a request; paid / failed settle a transfer the provider never reported back on */
const ACTIONS: Partial<Record<PayoutStatus, Action[]>> = { requested: ["approve", "reject"], approved: ["paid", "failed"], processing: ["paid", "failed"] };
const LIMIT = 50;

export default function Payouts() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const status = STATUSES.find((s) => s === params.get("status")) ?? "requested";
  const list = usePaged(["payouts", status], (after) => idPage(adminApi<{ items: AdminPayoutView[] }>("/payouts", { query: { status, after, limit: LIMIT } }), LIMIT));
  const [pending, setPending] = useState<{ payout: AdminPayoutView; action: Action } | null>(null);
  const act = useMutation({
    mutationFn: (v: { id: string; action: Action; note: string }) => adminApi(`/payouts/${v.id}`, { method: "POST", body: { action: v.action, note: v.note || undefined } }),
    onSuccess: () => {
      setPending(null);
      void qc.invalidateQueries({ queryKey: ["payouts"] });
    },
  });

  return (
    <>
      <PageHeader />
      <div className="adm-toolbar">
        {STATUSES.map((s) => <Chip key={s} selected={status === s} onClick={() => setParams({ status: s }, { replace: true })}>{t(`admin.payout.status.${s}`)}</Chip>)}
      </div>
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="wallet" title="admin.payouts.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(p) => p.id}
              columns={[
                { key: "account", header: t("admin.col.account"), render: (p) => <Link to={`/accounts?id=${p.accountId}`}>{p.username ? `@${p.username}` : p.accountId}</Link> },
                { key: "points", header: t("common.points"), render: (p) => <Points value={p.points.toLocaleString(locale)} size={15} label={t("common.points")} /> },
                { key: "amount", header: t("admin.col.amount"), render: (p) => money(p.amountMinor, p.currency, locale) },
                { key: "fee", header: t("admin.payout.fee"), render: (p) => money(p.feeMinor, p.currency, locale) },
                { key: "created", header: t("admin.col.created"), render: (p) => dateTime(p.createdAt, locale) },
                { key: "status", header: t("admin.col.status"), render: (p) => <Tag strong={p.status === "failed"}>{t(`admin.payout.status.${p.status}`)}</Tag> },
                { key: "note", header: t("admin.note"), render: (p) => p.note ?? "" },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (p) => (
                    <span className="row" style={{ gap: 6 }}>
                      {(ACTIONS[p.status] ?? []).map((a) => (
                        <Button key={a} size="sm" className="adm-btn" variant={a === "approve" || a === "paid" ? "primary" : "secondary"} onClick={() => { act.reset(); setPending({ payout: p, action: a }); }}>
                          {t(`admin.payout.action.${a}`)}
                        </Button>
                      ))}
                    </span>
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
          text={t(`admin.payout.confirm.${pending.action}`, { amount: money(pending.payout.amountMinor, pending.payout.currency, locale) })}
          confirmLabel={t(`admin.payout.action.${pending.action}`)}
          withNote={pending.action !== "approve"}
          pending={act.isPending}
          error={act.error}
          onConfirm={(note) => act.mutate({ id: pending.payout.id, action: pending.action, note })}
          onClose={() => setPending(null)}
        />
      ) : null}
    </>
  );
}
