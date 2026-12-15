import type { SeriesDetail } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Icon, Points, Skeleton } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { pricingLine } from "../components/Series.tsx";
import { QueryView } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/** Board DramaSeries: cover and facts, play and follow, synopsis, the episode grid and the pricing line */
export default function Series() {
  const t = useT();
  const navigate = useNavigate();
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const [reverse, setReverse] = useState(false);
  const q = useApi<SeriesDetail>(["series", id], `/drama/series/${id}`);
  const follow = useMutation({
    mutationFn: (on: boolean) => api(`/drama/series/${id}/follow`, { method: on ? "PUT" : "DELETE" }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["series", id] }),
  });
  const unlock = useMutation({
    mutationFn: () => api(`/drama/series/${id}/unlock`, { method: "POST", body: { episode: 0 } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["series", id] });
      void qc.invalidateQueries({ queryKey: ["points"] });
    },
  });
  return (
    <div className="series-page">
      <PageHeader back title={t("nav.drama")} />
      <QueryView
        query={q}
        skeleton={
          <div className="series-head" aria-hidden>
            <div className="series-card__cover series-head__cover" />
            <div className="grow stack"><Skeleton width="70%" height={28} /><Skeleton width="50%" /></div>
          </div>
        }
      >
        {(s) => {
          const released = s.episodeList.length;
          const planned = Math.max(released, s.plannedEpisodes ?? 0);
          const first = s.episodeList[0];
          const episodes = reverse ? [...s.episodeList].reverse() : s.episodeList;
          const upcoming = Array.from({ length: planned - released }, (_, i) => released + i + 1);
          const seriesPrice = s.pricing.mode === "free" ? undefined : s.pricing.seriesPrice;
          const canUnlockAll = seriesPrice !== undefined && !s.tipperFree && !s.seriesUnlocked;
          return (
            <>
              <div className="series-head">
                <div className="series-card__cover series-head__cover" style={{ backgroundImage: s.cover ? `url("${s.cover}")` : undefined }} role="img" aria-label={s.title} />
                <div className="series-head__body">
                  <h1 className="series-head__title" dir="auto">{s.title}</h1>
                  <div className="series-head__tags">
                    {s.genre ? <span>{t(`drama.genre.${s.genre}`)}</span> : null}
                    {s.status === "ongoing" || s.status === "completed" ? <span>{t(`drama.status.${s.status}`)}</span> : null}
                  </div>
                  <div className="series-head__meta">
                    {t("drama.episodes", { n: released })}
                    {s.plannedEpisodes ? ` · ${t("drama.planned", { n: s.plannedEpisodes })}` : ""}
                    {s.cadence ? <><br />{t(`drama.cadence.${s.cadence}`)}</> : null}
                  </div>
                  <Link to={`/u/${s.lead.username}`} className="series-head__meta">{t("drama.starring", { name: s.lead.displayName })}</Link>
                </div>
              </div>
              <div className="series-actions">
                {first ? <Button className="grow" onClick={() => navigate(`/s/${id}/e/${first.idx}`)}>{t("drama.watchEpisode", { n: first.idx })}</Button> : null}
                <Button variant="secondary" className={first ? "series-actions__follow" : "grow"} disabled={follow.isPending} onClick={() => follow.mutate(!s.following)}>
                  {t(s.following ? "drama.unfollow" : "drama.follow")}
                </Button>
              </div>
              {s.synopsis ? <p className="series-synopsis" dir="auto">{s.synopsis}</p> : null}
              {released ? (
                <>
                  <div className="series-section">
                    <h2>{t("drama.pickerTitle")}</h2>
                    <button type="button" className="link-button muted" onClick={() => setReverse(!reverse)}>{t(reverse ? "drama.order.oldest" : "drama.order.newest")}</button>
                  </div>
                  <div className="ep-grid">
                    {episodes.map((e) => (
                      <Link key={e.id} to={`/s/${id}/e/${e.idx}`} className={`ep${e.locked ? " ep--locked" : ""}`} aria-label={e.locked ? t("drama.episodeLocked", { n: e.idx }) : t("drama.episode", { n: e.idx })}>
                        {e.idx}
                        {e.locked ? <i><Icon name="lock" size={12} /></i> : null}
                      </Link>
                    ))}
                    {reverse ? null : upcoming.map((n) => <span key={n} className="ep ep--soon" aria-label={t("drama.episodeSoon", { n })}>{n}</span>)}
                  </div>
                </>
              ) : null}
              <div className="series-pricing">
                <div className="grow">
                  <div>{pricingLine(t, s.pricing)}</div>
                  {s.pricing.mode !== "free" && s.pricing.freeForTippers ? <div>{t("drama.pricing.tippers")}</div> : null}
                  {s.tipperFree ? <div>{t("drama.pricing.tipperFree")}</div> : null}
                </div>
                {canUnlockAll && seriesPrice !== undefined ? (
                  <Button size="sm" variant="secondary" disabled={unlock.isPending} onClick={() => unlock.mutate()}>
                    {t("drama.unlockSeries")} · <Points value={seriesPrice} size={13} />
                  </Button>
                ) : null}
              </div>
              {unlock.error instanceof ApiError ? <div role="alert" className="page-section muted">{t(unlock.error.messageKey)}</div> : null}
            </>
          );
        }}
      </QueryView>
    </div>
  );
}
