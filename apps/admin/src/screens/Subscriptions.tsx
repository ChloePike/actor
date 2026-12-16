import type { AdminSubscriptionView, Page, SubscriptionSummary } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { tierKey } from "../components/AccountPanel.tsx";
import { Stat } from "../components/Charts.tsx";
import { Confirm } from "../components/Confirm.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { date } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { Badge, Button, SearchInput, Table, IconButton, SegmentedControl } from "../ui/index.ts";

type Renewal = NonNullable<AdminSubscriptionView["membership"]>;
const renewalKey = (m: Renewal) => (m.status === "active" && m.cancelAtEnd ? "ending" : m.status);

const STATUSES = ["all", "active", "past_due", "canceled", "expired"] as const;
const PROVIDERS = ["", "stripe", "admin", "sandbox"] as const;

/**
 * Membership periods, newest first, with the active count per tier. A period billed by an auto-renewing membership
 * shows its renewal state and provider subscription; staff can stop the renewals.
 */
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
  const qc = useQueryClient();
  const [stopping, setStopping] = useState<AdminSubscriptionView | null>(null);
  const stop = useMutation({
    mutationFn: (id: string) => adminApi(`/memberships/${id}/cancel`, { method: "POST" }),
    onSuccess: async () => {
      setStopping(null);
      await qc.invalidateQueries({ queryKey: ["subscriptions"] });
    },
  });
  const accountLabel = (s: AdminSubscriptionView) => (s.account.username ? `@${s.account.username}` : s.account.id);

  return (
    <>
      <PageHeader />
      {summary.data ? (
        <div className="adm-stats">
          {Object.entries(summary.data.active).map(([tier, n]) => <Stat key={tier} label={t("admin.subs.active", { tier: t(tierKey(Number(tier))) })} value={n.toLocaleString(locale)} />)}
          <Stat label={t("admin.subs.new")} value={summary.data.newThisMonth.toLocaleString(locale)} />
          <Stat label={t("admin.subs.ended")} value={summary.data.endedThisMonth.toLocaleString(locale)} />
        </div>
      ) : null}
      <div className="adm-toolbar">
        <SearchInput placeholder={t("admin.subs.account")} value={account} onChange={(v) => set({ account: v })} />
        <SegmentedControl value={status} onChange={(s) => set({ status: s })} items={STATUSES.map((s) => ({ key: s, label: t(`admin.subs.status.${s}`) }))} />
        <SegmentedControl value={provider} onChange={(p) => set({ provider: p })} items={PROVIDERS.map((p) => ({ key: p, label: p ? t(`admin.subs.provider.${p}`) : t("admin.subs.provider.any") }))} />
      </div>
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="accounts" title="admin.subs.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <Table
              rows={rows}
              rowKey={(s) => s.id}
              columns={[
                { key: "account", header: t("admin.col.account"), render: (s) => <Link to={`/accounts?id=${s.account.id}`}>{accountLabel(s)}</Link> },
                { key: "plan", header: t("admin.subs.plan"), render: (s) => <span className="adm-mono">{s.planId}</span> },
                { key: "tier", header: t("admin.col.tier"), render: (s) => t(tierKey(s.tier)) },
                { key: "status", header: t("admin.col.status"), render: (s) => <Badge tone={s.status !== "active" ? "warning" : "neutral"}>{t(`admin.subs.status.${s.status}`)}</Badge> },
                { key: "period", header: t("admin.subs.period"), render: (s) => `${date(s.start, locale)} - ${date(s.end, locale)}` },
                { key: "provider", header: t("admin.subs.providerCol"), render: (s) => s.provider },
                { key: "renew", header: t("admin.subs.renew"), render: (s) => (s.membership ? <Badge tone={s.membership.status === "past_due" ? "warning" : "neutral"}>{t(`admin.subs.renew.${renewalKey(s.membership)}`)}</Badge> : "—") },
                { key: "ref", header: t("admin.subs.ref"), render: (s) => (s.membership?.providerRef ? <span className="adm-mono">{s.membership.providerRef}</span> : "—") },
                { key: "created", header: t("admin.col.created"), render: (s) => date(s.createdAt, locale) },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (s) => (s.membership && (s.membership.status === "active" || s.membership.status === "past_due")
                    ? <IconButton icon="stop" label={t("admin.subs.stop")} size="sm" onClick={() => { stop.reset(); setStopping(s); }} />
                    : "—"),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      {stopping?.membership ? (
        <Confirm
          title={t("admin.subs.stopTitle", { account: accountLabel(stopping) })}
          text={t("admin.subs.stopText")}
          confirmLabel={t("admin.subs.stop")}
          pending={stop.isPending}
          error={stop.error}
          onConfirm={() => stop.mutate(stopping.membership!.id)}
          onClose={() => setStopping(null)}
        />
      ) : null}
    </>
  );
}
