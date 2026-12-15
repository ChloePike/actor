import type { Page, ReportView } from "@app/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { ReportCard } from "../components/ReportCard.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { usePaged } from "../lib/paged.ts";

/** Open reports, oldest first: user reports and AI scan blocks (which arrive already taken down). */
export default function Moderation() {
  const qc = useQueryClient();
  const list = usePaged(["reports"], (cursor) => adminApi<Page<ReportView>>("/reports", { query: { cursor, limit: 30 } }));
  return (
    <>
      <PageHeader title="admin.nav.moderation" />
      <PagedView query={list} skeleton={<TableSkeleton rows={5} cols={2} />} empty={<Empty icon="shield" title="admin.moderation.empty" text="admin.moderation.emptyText" />}>
        {(items) => items.map((r) => <ReportCard key={r.id} report={r} onDone={() => void qc.invalidateQueries({ queryKey: ["reports"] })} />)}
      </PagedView>
    </>
  );
}
