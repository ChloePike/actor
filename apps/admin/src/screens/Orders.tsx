import type { AdminOrderView } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, DataTable, SearchField, Tag } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Confirm } from "../components/Confirm.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { dateTime, money } from "../lib/format.ts";
import { idPage, usePaged } from "../lib/paged.ts";

const LIMIT = 50;

export default function Orders() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const account = params.get("account") ?? "";
  const accountId = useDebounced(account.trim());
  const list = usePaged(["orders", accountId], (before) => idPage(adminApi<{ items: AdminOrderView[] }>("/orders", { query: { account: accountId, before, limit: LIMIT } }), LIMIT));
  const [refunding, setRefunding] = useState<AdminOrderView | null>(null);
  const refund = useMutation({
    mutationFn: (id: string) => adminApi(`/orders/${id}/refund`, { method: "POST" }),
    onSuccess: () => {
      setRefunding(null);
      void qc.invalidateQueries({ queryKey: ["orders"] });
    },
  });
  const who = (o: AdminOrderView) => (o.username ? `@${o.username}` : o.accountId);

  return (
    <>
      <PageHeader title="admin.nav.orders" />
      <div className="adm-toolbar">
        <SearchField placeholder={t("admin.orders.account")} value={account} onChange={(v) => setParams(v ? { account: v } : {}, { replace: true })} />
      </div>
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="cash" title="admin.orders.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(o) => o.id}
              columns={[
                { key: "id", header: t("admin.col.order"), render: (o) => <span className="adm-mono">{o.id}</span> },
                { key: "account", header: t("admin.col.account"), render: (o) => <Link to={`/accounts?id=${o.accountId}`}>{who(o)}</Link> },
                { key: "item", header: t("admin.col.item"), render: (o) => (o.kind === "points" ? t("admin.order.points", { n: o.quantity.toLocaleString(locale) }) : t("admin.order.subscription", { plan: o.sku, days: o.quantity })) },
                { key: "amount", header: t("admin.col.amount"), align: "end", render: (o) => money(o.amountMinor, o.currency, locale) },
                { key: "status", header: t("admin.col.status"), render: (o) => <Tag strong={o.status === "refunded" || o.status === "failed"}>{t(`admin.order.status.${o.status}`)}</Tag> },
                { key: "created", header: t("admin.col.created"), render: (o) => dateTime(o.createdAt, locale) },
                { key: "actions", header: "", align: "end", render: (o) => (o.status === "paid" ? <Button size="sm" variant="secondary" onClick={() => { refund.reset(); setRefunding(o); }}>{t("admin.order.refund")}</Button> : null) },
              ]}
            />
          </div>
        )}
      </PagedView>
      {refunding ? (
        <Confirm
          title={t("admin.order.refundTitle", { amount: money(refunding.amountMinor, refunding.currency, locale), name: who(refunding) })}
          text={t("admin.order.refundText")}
          confirmLabel={t("admin.order.refund")}
          pending={refund.isPending}
          error={refund.error}
          onConfirm={() => refund.mutate(refunding.id)}
          onClose={() => setRefunding(null)}
        />
      ) : null}
    </>
  );
}
