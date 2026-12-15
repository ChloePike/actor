import type { AdminPlanView } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, DataTable, Tag } from "@app/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { tierKey } from "../components/AccountPanel.tsx";
import { PlanForm } from "../components/PlanForm.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { money } from "../lib/format.ts";

/** Subscription price list. Changes apply to new orders at once; existing orders keep the price they were created with. */
export default function Plans() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["plans"], queryFn: () => adminApi<{ items: AdminPlanView[] }>("/plans") });
  const [editing, setEditing] = useState<AdminPlanView | "new" | null>(null);
  return (
    <>
      <PageHeader title="admin.nav.plans">
        <Button size="sm" onClick={() => setEditing("new")}>{t("admin.plan.new")}</Button>
      </PageHeader>
      <QueryView query={q} skeleton={<TableSkeleton rows={4} />} isEmpty={(d) => !d.items.length} empty={<Empty icon="member" title="admin.plans.empty" />}>
        {(d) => (
          <div className="adm-table-pad">
            <DataTable
              rows={d.items}
              rowKey={(p) => p.id}
              onRowClick={setEditing}
              columns={[
                { key: "id", header: t("admin.plan.id"), render: (p) => <span className="adm-mono">{p.id}</span> },
                { key: "tier", header: t("admin.col.tier"), render: (p) => t(tierKey(p.tier)) },
                { key: "period", header: t("admin.plan.periodLabel"), render: (p) => t(`admin.plan.period.${p.period}`) },
                { key: "days", header: t("admin.plan.days"), align: "end", render: (p) => p.periodDays },
                { key: "price", header: t("admin.col.amount"), align: "end", render: (p) => money(p.priceMinor, p.currency, locale) },
                { key: "active", header: t("admin.col.status"), render: (p) => <Tag strong={!p.active}>{t(p.active ? "admin.plan.onSale" : "admin.plan.offSale")}</Tag> },
              ]}
            />
          </div>
        )}
      </QueryView>
      {editing ? (
        <PlanForm
          plan={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void qc.invalidateQueries({ queryKey: ["plans"] });
          }}
        />
      ) : null}
    </>
  );
}
