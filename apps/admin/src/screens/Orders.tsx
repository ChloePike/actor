import type { AdminOrderView, AdminPlanView, OrderStats } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { tierKey } from "../components/AccountPanel.tsx";
import { Stat } from "../components/Charts.tsx";
import { Confirm } from "../components/Confirm.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi, adminDownload } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { money, useShortDate } from "../lib/format.ts";
import { idPage, usePaged } from "../lib/paged.ts";
import { useCan } from "../lib/session.tsx";
import { Badge, Button, IconButton, RowActions, SearchInput, SegmentedControl, Table, Toolbar, ToolbarSpacer, type Tone } from "../ui/index.ts";

const LIMIT = 50;

/** The board's filter chips: an order kind or an order status */
const FILTERS = {
  all: {},
  subscription: { kind: "subscription" },
  points: { kind: "points" },
  character_slot: { kind: "character_slot" },
  refunded: { status: "refunded" },
  failed: { status: "failed" },
} as const satisfies Record<string, { kind?: AdminOrderView["kind"]; status?: AdminOrderView["status"] }>;
type Filter = keyof typeof FILTERS;

function OrderStatCards() {
  const t = useT();
  const locale = useLocale();
  const stats = useQuery({ queryKey: ["orders-stats"], queryFn: () => adminApi<OrderStats>("/orders/stats") }).data;
  if (!stats) return null;
  const { active, newThisMonth, endedThisMonth } = stats.subscriptions;
  const activeTotal = Object.values(active).reduce((a, b) => a + b, 0);
  const n = (x: number) => x.toLocaleString(locale);
  return (
    <div className="adm-stats">
      <Stat
        label={t("admin.orders.stat.active")}
        value={n(activeTotal)}
        note={Object.entries(active).map(([tier, c]) => `${t(tierKey(Number(tier)))} ${n(c)}`).join(" · ") || undefined}
      />
      <Stat label={t("admin.orders.stat.new")} value={n(newThisMonth)} />
      <Stat label={t("admin.orders.stat.ended")} value={n(endedThisMonth)} note={activeTotal ? t("admin.orders.stat.churn", { pct: ((endedThisMonth / activeTotal) * 100).toFixed(1) }) : undefined} />
      <Stat label={t("admin.orders.stat.topup")} value={money(stats.topupMinor, "USD", locale)} />
      <Stat label={t("admin.orders.stat.refunds")} value={money(stats.refundMinor, "USD", locale)} note={t("admin.stat.count", { n: stats.refunds })} />
    </div>
  );
}

export default function Orders() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const account = params.get("account") ?? "";
  const accountId = useDebounced(account.trim());
  const filter: Filter = (params.get("filter") ?? "") in FILTERS ? (params.get("filter") as Filter) : "all";
  const setParam = (key: "account" | "filter", value: string) => {
    const next = new URLSearchParams(params);
    if (value && value !== "all") next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const short = useShortDate();
  const list = usePaged(["orders", accountId, filter], (before) => idPage(adminApi<{ items: AdminOrderView[] }>("/orders", { query: { account: accountId, ...FILTERS[filter], before, limit: LIMIT } }), LIMIT));
  const exporting = useMutation({ mutationFn: () => adminDownload("/orders/export", { account: accountId || undefined, ...FILTERS[filter] }, "orders.csv") });
  const [refunding, setRefunding] = useState<AdminOrderView | null>(null);
  const refund = useMutation({
    mutationFn: (id: string) => adminApi(`/orders/${id}/refund`, { method: "POST" }),
    onSuccess: () => {
      setRefunding(null);
      void qc.invalidateQueries({ queryKey: ["orders"] });
      void qc.invalidateQueries({ queryKey: ["orders-stats"] });
      void qc.invalidateQueries({ queryKey: ["subscriptions"] });
    },
  });
  const plans = useQuery({ queryKey: ["plans"], queryFn: () => adminApi<{ items: AdminPlanView[] }>("/plans"), enabled: useCan("plans") }).data?.items;
  const item = (o: AdminOrderView) => {
    if (o.kind === "points") return t("admin.order.points", { n: o.quantity.toLocaleString(locale) });
    if (o.kind === "character_slot") return t(o.sku === "permanent" ? "admin.order.permanentSlot" : "admin.order.characterSlot");
    const plan = plans?.find((p) => p.id === o.sku);
    return plan ? `${t(tierKey(plan.tier))} · ${t(`admin.plan.period.${plan.period}`)}` : t("admin.order.subscription", { plan: o.sku, days: o.quantity });
  };
  const who = (o: AdminOrderView) => (o.username ? `@${o.username}` : o.accountId);

  return (
    <>
      <PageHeader />
      <OrderStatCards />
      <Toolbar>
        <SearchInput placeholder={t("admin.orders.account")} value={account} onChange={(v) => setParam("account", v)} />
        <SegmentedControl items={(Object.keys(FILTERS) as Filter[]).map((f) => ({ key: f, label: t(`admin.orders.filter.${f}`) }))} value={filter} onChange={(f) => setParam("filter", f)} />
        <ToolbarSpacer />
        <Button size="sm" variant="secondary" icon="export" loading={exporting.isPending} onClick={() => exporting.mutate()}>{t("admin.export.open")}</Button>
      </Toolbar>
      <ErrorLine error={exporting.error} />
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="orders" title="admin.orders.empty" />}>
        {(rows) => (
          <div>
            <Table
              rows={rows}
              rowKey={(o) => o.id}
              columns={[
                { key: "id", header: t("admin.col.order"), render: (o) => <span className="adm-mono">{o.id}</span> },
                { key: "account", header: t("admin.col.account"), render: (o) => <Link to={`/accounts?id=${o.accountId}`}>{who(o)}</Link> },
                { key: "item", header: t("admin.col.item"), render: item },
                { key: "amount", header: t("admin.col.amount"), align: "end", render: (o) => money(o.amountMinor, o.currency, locale) },
                { key: "status", header: t("admin.col.status"), render: (o) => <Badge tone={o.status === "paid" ? "success" : o.status === "failed" ? "danger" : o.status === "refunded" || o.status === "disputed" ? "warning" : "neutral"}>{t(`admin.order.status.${o.status}`)}</Badge> },
                { key: "created", header: t("admin.col.created"), render: (o) => short(o.createdAt) },
                { key: "actions", header: t("admin.col.actions"), align: "end", render: (o) => <RowActions>{o.status === "paid" ? <IconButton icon="refund" size="sm" variant="danger" label={t("admin.order.refund")} onClick={() => { refund.reset(); setRefunding(o); }} /> : null}</RowActions> },
              ]}
            />
          </div>
        )}
      </PagedView>
      {refunding ? (
        <Confirm
          title={t("admin.order.refundTitle", { amount: money(refunding.amountMinor, refunding.currency, locale), name: who(refunding) })}
          text={t(refunding.renews ? "admin.order.refundRenewText" : "admin.order.refundText")}
          confirmLabel={t("admin.order.refund")}
          danger
          pending={refund.isPending}
          error={refund.error}
          onConfirm={() => refund.mutate(refunding.id)}
          onClose={() => setRefunding(null)}
        />
      ) : null}
    </>
  );
}
