import type { Page, StaffNoticeView } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { money, useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { Badge, CountBadge, Table } from "../ui/index.ts";

/** Staff alerts of the viewer's areas, newest first. Opening the inbox marks everything read; this visit still shows what was new. */
export default function Inbox() {
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const qc = useQueryClient();
  const list = usePaged(["inbox"], (cursor) => adminApi<Page<StaffNoticeView>>("/inbox", { query: { cursor } }));
  const marked = useRef(false);
  useEffect(() => {
    if (!list.data || marked.current) return;
    marked.current = true;
    void adminApi("/inbox/read", { method: "POST" }).then(() => qc.invalidateQueries({ queryKey: ["inbox", "unread"] }));
  }, [list.data, qc]);
  const usd = (cents: number) => money(cents, "USD", locale);
  const text = (n: StaffNoticeView) =>
    n.kind === "cost_total"
      ? t("admin.cost.alertTotal", { day: n.day, cost: usd(n.cost), limit: usd(n.limit) })
      : n.kind === "appeal"
        ? t("admin.inbox.appealText", { name: n.account.username ? `@${n.account.username}` : n.account.id, decision: t(`admin.penalty.kind.${n.decision}`) })
        : n.kind === "payout_overdue"
          ? t("admin.inbox.payoutOverdue", { name: n.account.username ? `@${n.account.username}` : n.account.id, days: n.days })
        : t("admin.cost.alertCharacter", { name: n.character.username ? `@${n.character.username}` : n.character.id, day: n.day, cost: usd(n.cost), limit: usd(n.limit) });
  return (
    <>
      <PageHeader />
      <PagedView query={list} skeleton={<TableSkeleton cols={3} />} empty={<Empty icon="inbox" title="admin.inbox.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <Table
              rows={rows}
              rowKey={(n) => n.id}
              columns={[
                { key: "new", header: "", render: (n) => (n.unread ? <CountBadge label={t("admin.inbox.new")} /> : null) },
                { key: "kind", header: t("admin.inbox.kind"), render: (n) => <Badge>{t(`admin.inbox.kind.${n.kind}`)}</Badge> },
                { key: "text", header: t("admin.inbox.text"), render: (n) => <Link to={n.kind === "appeal" ? "/moderation/appeals" : n.kind === "payout_overdue" ? "/payouts" : `/${n.area}`}>{text(n)}</Link> },
                { key: "at", header: t("admin.col.created"), render: (n) => short(n.createdAt) },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
