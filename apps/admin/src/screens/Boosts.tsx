import type { AdminBoostRow, Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Chip, DataTable, Tag } from "@app/ui";
import { useState } from "react";
import { Link } from "react-router";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { dateTime } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";

/** Boost orders, newest first: budget, delivery and points used. Prices are on the pricing page. */
export default function Boosts() {
  const t = useT();
  const locale = useLocale();
  const [active, setActive] = useState(false);
  const list = usePaged(["boosts", active], (cursor) => adminApi<Page<AdminBoostRow>>("/boosts", { query: { active: active ? "1" : undefined, cursor } }));
  const n = (v: number) => v.toLocaleString(locale);
  return (
    <>
      <PageHeader title="admin.nav.boosts" />
      <div className="adm-toolbar">
        <Chip selected={!active} onClick={() => setActive(false)}>{t("admin.boost.all")}</Chip>
        <Chip selected={active} onClick={() => setActive(true)}>{t("admin.boost.active")}</Chip>
      </div>
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="trend" title="admin.boost.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(b) => b.id}
              columns={[
                { key: "account", header: t("admin.col.account"), render: (b) => (b.account ? <Link to={`/accounts?id=${b.account.id}`}>@{b.account.username}</Link> : "-") },
                { key: "post", header: t("admin.boost.post"), render: (b) => <span className="adm-mono">{b.postId}</span> },
                { key: "goal", header: t("admin.boost.goal"), render: (b) => t(`boost.goal.${b.goal}`) },
                { key: "budget", header: t("admin.boost.budget"), align: "end", render: (b) => n(b.budget) },
                { key: "served", header: t("admin.boost.served"), align: "end", render: (b) => t("admin.boost.servedOf", { served: n(b.served), total: n(b.impressions) }) },
                { key: "spent", header: t("admin.boost.spent"), align: "end", render: (b) => n(b.spent) },
                { key: "status", header: t("admin.col.status"), render: (b) => <Tag strong={b.status === "active"}>{t(`admin.boost.status.${b.status}`)}</Tag> },
                { key: "ends", header: t("admin.boost.ends"), render: (b) => dateTime(b.endedAt ?? b.endsAt, locale) },
                { key: "created", header: t("admin.col.created"), render: (b) => dateTime(b.createdAt, locale) },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
