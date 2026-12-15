import type { AdminSubscriptionView, Page, SubscriptionSummary } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Chip, DataTable, SearchField, Tag } from "@app/ui";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { tierKey } from "../components/AccountPanel.tsx";
import { Stat } from "../components/Charts.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { date } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";

const STATUSES = ["all", "active", "past_due", "canceled", "expired"] as const;
const PROVIDERS = ["", "stripe", "admin", "sandbox"] as const;

/** Subscription periods (prepaid, no auto-charge), newest first, with the active count per tier. */
export default function Subscriptions() {
  const t = useT();
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const status = (STATUSES as readonly string[]).includes(params.get("status") ?? "") ? (params.get("status") as (typeof STATUSES)[number]) : "all";
  const provider = (PROVIDERS as readonly string[]).includes(params.get("provider") ?? "") ? (params.get("provider") ?? "") : "";
  const account = params.get("account") ?? "";
  const who = useDebounced(account.trim());
  const set = (next: Record<string, string>) => setParams(Object.fromEntries(Object.entries({ status, provider, account, ...next }).filter(([, v]) => v && v !== "all")), { replace: true });
  const summary = useQuery({ queryKey: ["subscriptions-summary"], queryFn: () => adminApi<SubscriptionSummary>("/subscriptions/summary") });
  const list = usePaged(["subscriptions", status, provider, who], (cursor) => adminApi<Page<AdminSubscriptionView>>("/subscriptions", { query: { status, provider, account: who, cursor } }));

  return (
    <>
      <PageHeader title="admin.nav.subscriptions" />
      {summary.data ? (
        <div className="adm-stats">
          {Object.entries(summary.data.active).map(([tier, n]) => <Stat key={tier} label={t("admin.subs.active", { tier: t(tierKey(Number(tier))) })} value={n.toLocaleString(locale)} />)}
          <Stat label={t("admin.subs.new")} value={summary.data.newThisMonth.toLocaleString(locale)} />
          <Stat label={t("admin.subs.ended")} value={summary.data.endedThisMonth.toLocaleString(locale)} />
        </div>
      ) : null}
      <div className="adm-toolbar">
        <SearchField placeholder={t("admin.subs.account")} value={account} onChange={(v) => set({ account: v })} />
        {STATUSES.map((s) => <Chip key={s} selected={status === s} onClick={() => set({ status: s })}>{t(`admin.subs.status.${s}`)}</Chip>)}
        {PROVIDERS.map((p) => <Chip key={p || "any"} selected={provider === p} onClick={() => set({ provider: p })}>{p ? t(`admin.subs.provider.${p}`) : t("admin.subs.provider.any")}</Chip>)}
      </div>
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="member" title="admin.subs.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(s) => s.id}
              columns={[
                { key: "account", header: t("admin.col.account"), render: (s) => <Link to={`/accounts?id=${s.account.id}`}>{s.account.username ? `@${s.account.username}` : s.account.id}</Link> },
                { key: "plan", header: t("admin.subs.plan"), render: (s) => <span className="adm-mono">{s.planId}</span> },
                { key: "tier", header: t("admin.col.tier"), render: (s) => t(tierKey(s.tier)) },
                { key: "status", header: t("admin.col.status"), render: (s) => <Tag strong={s.status !== "active"}>{t(`admin.subs.status.${s.status}`)}</Tag> },
                { key: "period", header: t("admin.subs.period"), render: (s) => `${date(s.start, locale)} - ${date(s.end, locale)}` },
                { key: "provider", header: t("admin.subs.providerCol"), render: (s) => s.provider },
                { key: "created", header: t("admin.col.created"), render: (s) => date(s.createdAt, locale) },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
