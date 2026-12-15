import type { Page, TipLedgerRow } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Chip, DataTable, Points, SearchField } from "@app/ui";
import { Link, useSearchParams } from "react-router";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";

const RANGES = ["1", "7", "30"] as const;
const SUBJECTS = new Set(["post", "story", "episode"]);
const who = (a: { id: string; username: string | null }) => <Link to={`/accounts?id=${a.id}`}>{a.username ? `@${a.username}` : a.id}</Link>;

/** Tip ledger: what each tip cost the sender, the platform fee, and what the creator earned. */
export default function Tips() {
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const days = (RANGES as readonly string[]).includes(params.get("days") ?? "") ? (params.get("days") as (typeof RANGES)[number]) : "7";
  const account = params.get("account") ?? "";
  const acc = useDebounced(account.trim());
  const set = (next: Record<string, string>) => setParams(Object.fromEntries(Object.entries({ days, account, ...next }).filter(([, v]) => v)), { replace: true });
  const list = usePaged(["tips", days, acc], (cursor) => adminApi<Page<TipLedgerRow>>("/tips", { query: { days, account: acc, cursor } }));
  const n = (v: number) => v.toLocaleString(locale);
  return (
    <>
      <PageHeader />
      <div className="adm-toolbar">
        <SearchField placeholder={t("admin.tips.account")} value={account} onChange={(v) => set({ account: v })} />
        {RANGES.map((d) => <Chip key={d} selected={days === d} onClick={() => set({ days: d })}>{t(d === "1" ? "admin.range.today" : d === "7" ? "admin.range.7d" : "admin.range.30d")}</Chip>)}
      </div>
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="cash" title="admin.tips.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                { key: "created", header: t("admin.col.time"), render: (r) => short(r.createdAt) },
                { key: "from", header: t("admin.tips.from"), render: (r) => who(r.from) },
                { key: "to", header: t("admin.tips.to"), render: (r) => who(r.to) },
                { key: "subject", header: t("admin.tips.subject"), render: (r) => (r.subject && SUBJECTS.has(r.subject) ? t(`admin.tips.on.${r.subject as "post" | "story" | "episode"}`) : (r.subject ?? t("admin.tips.on.profile"))) },
                { key: "points", header: t("admin.tips.points"), render: (r) => <Points value={n(r.points)} size={15} label={t("common.points")} /> },
                { key: "fee", header: t("admin.tips.fee"), render: (r) => n(r.fee) },
                { key: "net", header: t("admin.tips.net"), render: (r) => n(r.net) },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
