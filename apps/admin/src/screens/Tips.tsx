import type { MessageLedgerRow, Page, TipLedgerRow } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi, adminDownload } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { Button, Points, SearchInput, Table, SegmentedControl } from "../ui/index.ts";

const RANGES = ["1", "7", "30"] as const;
const SUBJECTS = new Set(["post", "story", "episode"]);
const who = (a: { id: string; username: string | null }) => <Link to={`/accounts?id=${a.id}`}>{a.username ? `@${a.username}` : a.id}</Link>;

/**
 * Tip ledger (/tips) and paid message ledger (/messages, board AdminPayMsgs): what each one cost the payer, the
 * platform fee, and what the payee earned.
 */
export default function Tips() {
  const messages = useLocation().pathname.startsWith("/messages");
  const kind = messages ? "messages" : "tips";
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const days = (RANGES as readonly string[]).includes(params.get("days") ?? "") ? (params.get("days") as (typeof RANGES)[number]) : "7";
  const account = params.get("account") ?? "";
  const acc = useDebounced(account.trim());
  const set = (next: Record<string, string>) => setParams(Object.fromEntries(Object.entries({ days, account, ...next }).filter(([, v]) => v)), { replace: true });
  const list = usePaged([kind, days, acc], (cursor) => adminApi<Page<TipLedgerRow | MessageLedgerRow>>(`/${kind}`, { query: { days, account: acc, cursor } }));
  const exporting = useMutation({ mutationFn: () => adminDownload(`/${kind}/export`, { days, account: acc || undefined }, `${kind}.csv`) });
  const n = (v: number) => v.toLocaleString(locale);
  const subject = (s: string | null) => (s && SUBJECTS.has(s) ? t(`admin.tips.on.${s as "post" | "story" | "episode"}`) : (s ?? t("admin.tips.on.profile")));
  return (
    <>
      <PageHeader />
      <div className="adm-toolbar">
        <SearchInput placeholder={t("admin.tips.account")} value={account} onChange={(v) => set({ account: v })} />
        <SegmentedControl value={days} onChange={(d) => set({ days: d })} items={RANGES.map((d) => ({ key: d, label: t(d === "1" ? "admin.range.today" : d === "7" ? "admin.range.7d" : "admin.range.30d") }))} />
        <Button size="sm" variant="secondary" disabled={exporting.isPending} onClick={() => exporting.mutate()}>{t("admin.export.open")}</Button>
      </div>
      <ErrorLine error={exporting.error} />
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="orders" title={messages ? "admin.messages.empty" : "admin.tips.empty"} />}>
        {(rows) => (
          <div className="adm-table-pad">
            <Table
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                { key: "created", header: t("admin.col.time"), render: (r) => short(r.createdAt) },
                { key: "from", header: t("admin.tips.from"), render: (r) => who(r.from) },
                { key: "to", header: t("admin.tips.to"), render: (r) => who(r.to) },
                ...(messages ? [] : [{ key: "subject", header: t("admin.tips.subject"), render: (r: TipLedgerRow | MessageLedgerRow) => subject("subject" in r ? r.subject : null) }]),
                { key: "points", header: t("admin.tips.points"), align: "end", render: (r) => <Points value={n(r.points)} label={t("common.points")} /> },
                { key: "fee", header: t("admin.tips.fee"), align: "end", render: (r) => n(r.fee) },
                { key: "net", header: t("admin.tips.net"), align: "end", render: (r) => n(r.net) },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
