import type { SeriesView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Icon, MenuRow, Points, Skeleton } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { QueryView } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

type Detail = SeriesView & { episodeList: Array<{ id: string; idx: number; title: string; locked: boolean; price: number }> };

export default function Series() {
  const t = useT();
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const q = useApi<Detail>(["series", id], `/drama/series/${id}`);
  const follow = useMutation({
    mutationFn: (on: boolean) => api(`/drama/series/${id}/follow`, { method: on ? "PUT" : "DELETE" }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["series", id] }),
  });
  return (
    <>
      <PageHeader back title={q.data?.title ?? ""} />
      <QueryView query={q} skeleton={<div className="page-section stack"><Skeleton height={200} /><Skeleton width="60%" /></div>}>
        {(s) => (
          <>
            <div className="page-section stack">
              <div className="series-card__cover" style={{ maxWidth: 220, backgroundImage: s.cover ? `url("${s.cover}")` : undefined }} />
              <h1 style={{ margin: 0, fontSize: 22 }}>{s.title}</h1>
              <Link to={`/u/${s.lead.username}`} className="muted">@{s.lead.username}</Link>
              <p style={{ margin: 0 }}>{s.synopsis}</p>
              <div className="row">
                <Button variant={s.following ? "secondary" : "primary"} onClick={() => follow.mutate(!s.following)}>{t(s.following ? "drama.unfollow" : "drama.follow")}</Button>
                {s.pricing.mode === "series_only" ? <Button variant="secondary" onClick={() => void api(`/drama/series/${id}/unlock`, { method: "POST", body: { episode: 0 } }).then(() => qc.invalidateQueries({ queryKey: ["series", id] }))}>{t("drama.unlockSeries")} · <Points value={s.pricing.seriesPrice} /></Button> : null}
              </div>
            </div>
            {s.episodeList.map((e) => (
              <Link key={e.id} to={`/s/${id}/e/${e.idx}`} style={{ display: "block" }}>
                <MenuRow description={e.title} trailing={e.locked ? <span className="row muted"><Icon name="lock" size={16} /><Points value={e.price} /></span> : <Icon name="play" size={18} />}>
                  {t("drama.episode", { n: e.idx })}
                </MenuRow>
              </Link>
            ))}
          </>
        )}
      </QueryView>
    </>
  );
}
