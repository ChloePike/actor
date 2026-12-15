import type { CreatorApplication } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, DataTable } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { dateTime } from "../lib/format.ts";

/** Creator program applications awaiting review, oldest first. */
export default function Creators() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["creators"], queryFn: () => adminApi<{ items: CreatorApplication[] }>("/creator-applications") });
  const decide = useMutation({
    mutationFn: (v: { id: string; approve: boolean }) => adminApi(`/creator-applications/${v.id}`, { method: "POST", body: { approve: v.approve } }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["creators"] }),
  });
  return (
    <>
      <PageHeader title="admin.nav.creators" />
      <ErrorLine error={decide.error} />
      <QueryView query={q} skeleton={<TableSkeleton rows={4} cols={3} />} isEmpty={(d) => !d.items.length} empty={<Empty icon="sparkle" title="admin.creators.empty" />}>
        {(d) => (
          <div className="adm-table-pad">
            <DataTable
              rows={d.items}
              rowKey={(a) => a.accountId}
              columns={[
                { key: "account", header: t("admin.col.account"), render: (a) => <Link to={`/accounts?id=${a.accountId}`}>{a.username ? `@${a.username}` : a.accountId}</Link> },
                { key: "applied", header: t("admin.creators.applied"), render: (a) => dateTime(a.appliedAt, locale) },
                {
                  key: "actions",
                  header: "",
                  align: "end",
                  render: (a) => (
                    <span className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                      <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: a.accountId, approve: true })}>{t("admin.approve")}</Button>
                      <Button size="sm" variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate({ id: a.accountId, approve: false })}>{t("admin.reject")}</Button>
                    </span>
                  ),
                },
              ]}
            />
          </div>
        )}
      </QueryView>
    </>
  );
}
