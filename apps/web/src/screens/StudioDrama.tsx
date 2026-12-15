import type { CreatorStatus, SeriesDetail, StudioSeries } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Skeleton } from "@app/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { SeriesSettingsForm, StudioSeriesRow } from "../components/DramaStudio.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { Empty, ListSkeleton, QueryView } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/** /studio/drama: the series the account owns (boards DramaManage, DramaManageEmpty). */
export function StudioDramaList() {
  const t = useT();
  return (
    <>
      <PageHeader back title={t("studio.drama.title")} />
      <PagedList<StudioSeries>
        queryKey={["drama", "mine"]}
        path="/drama/mine"
        skeleton={<ListSkeleton rows={3} lines={3} avatar={54} />}
        empty={<Empty icon="shorts" title="studio.drama.empty.title" text="studio.drama.empty.text" />}
      >
        {(s) => <StudioSeriesRow key={s.id} item={s} />}
      </PagedList>
    </>
  );
}

/** /studio/drama/:id: pricing and update schedule of one series. */
export function StudioSeriesSettings() {
  const t = useT();
  const id = useParams().id!;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useApi<SeriesDetail>(["series", id], `/drama/series/${id}`);
  const creator = useApi<{ status: CreatorStatus }>(["creator"], "/me/creator");
  const both = { data: q.data && creator.data ? { series: q.data, creator: creator.data.status === "approved" } : undefined, isPending: q.isPending || creator.isPending, error: q.error ?? creator.error, refetch: () => Promise.all([q.refetch(), creator.refetch()]) };
  return (
    <>
      <PageHeader back title={q.data?.title ?? t("studio.drama.settings")} />
      <QueryView query={both} skeleton={<div className="page-section stack"><Skeleton width="40%" /><ListSkeleton rows={3} lines={2} avatar={18} /></div>}>
        {(d) => (
          <SeriesSettingsForm
            series={d.series}
            creator={d.creator}
            onSaved={() => {
              void qc.invalidateQueries({ queryKey: ["series", id] });
              void qc.invalidateQueries({ queryKey: ["drama", "mine"] });
              navigate(-1);
            }}
          />
        )}
      </QueryView>
    </>
  );
}
