import type { SeriesDetail } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { AiTag, Avatar, Button, CreatorLine, Icon, Skeleton } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { UnlockSheet } from "../components/Episode.tsx";
import { pricingLine } from "../components/Series.tsx";
import { SeriesActions } from "../components/AccountActions.tsx";
import { Empty, QueryView } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { useSession } from "../lib/session.tsx";
import { compactNumber } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/** Board DramaSeries: cover and facts, play and follow, synopsis, cast, the episode grid and the pricing line */
export default function Series() {
  const t = useT();
  const { signedIn } = useSession();
  const navigate = useNavigate();
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const [reverse, setReverse] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const q = useApi<SeriesDetail>(["series", id], `/drama/series/${id}`);
  const follow = useMutation({
    mutationFn: (on: boolean) => api(`/drama/series/${id}/follow`, { method: on ? "PUT" : "DELETE" }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["series", id] }),
  });
  return (
    <div className="series-page">
      <PageHeader back title={t("nav.drama")} trailing={q.data ? <SeriesActions seriesId={q.data.id} title={q.data.title} /> : null} />
      <QueryView
        query={q}
        notFound={
          <Empty icon="shorts" title="drama.gone.title" text="drama.gone.text">
            <Button variant="secondary" onClick={() => void navigate("/drama", { state: { tab: "shelf" } })}>{t("drama.gone.back")}</Button>
          </Empty>
        }
        skeleton={
          <div className="series-head" aria-hidden>
            <div className="series-card__cover series-head__cover" />
            <div className="grow stack"><Skeleton width="70%" height={28} /><Skeleton width="50%" /></div>
          </div>
        }
      >
        {(s) => {
          const released = s.episodeList.length;
          const latest = s.episodeList[released - 1]?.idx ?? 0;
          const planned = Math.max(latest, s.plannedEpisodes ?? 0);
          const start = s.resumeEpisode ?? s.episodeList[0]?.idx;
          const episodes = reverse ? [...s.episodeList].reverse() : s.episodeList;
          const upcoming = Array.from({ length: planned - latest }, (_, i) => latest + i + 1);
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
                    {s.plannedEpisodes ? t("drama.progress", { n: latest, total: s.plannedEpisodes }) : t("drama.upTo", { n: latest })}
                    {s.cadence ? <><br />{t(`drama.cadence.${s.cadence}`)}</> : null}
                  </div>
                  <div className="series-head__stats">
                    <b>{compactNumber(s.views)}</b> <span className="muted">{t("drama.stats.plays")}</span>
                    <b>{compactNumber(s.followers)}</b> <span className="muted">{t("drama.stats.followers")}</span>
                  </div>
                </div>
              </div>
              <div className="series-actions">
                {start !== undefined ? (
                  <Button className="grow" onClick={() => navigate(`/s/${id}/e/${start}`)}>
                    {s.resumeEpisode ? t("drama.resume", { n: start }) : t("drama.watchEpisode", { n: start })}
                  </Button>
                ) : null}
                {signedIn ? (
                  <Button variant="secondary" className={start !== undefined ? "series-actions__follow" : "grow"} disabled={follow.isPending} onClick={() => follow.mutate(!s.following)}>
                    {t(s.following ? "drama.unfollow" : "drama.follow")}
                  </Button>
                ) : null}
              </div>
              {s.synopsis ? <p className="series-synopsis" dir="auto">{s.synopsis}</p> : null}
              {s.cast.length ? (
                <>
                  <div className="series-section"><h2>{t("drama.cast")}</h2></div>
                  <div className="series-cast">
                    {s.cast.map(({ account, role }) => (
                      <Link key={account.id} to={`/u/${account.username}`} className="series-cast__item">
                        <Avatar src={account.avatar} size={52} alt="" />
                        <span className="series-cast__name"><span className="ellipsis" dir="auto">{account.displayName}</span>{account.kind === "character" ? <AiTag /> : null}</span>
                        <span className="series-cast__role">{t(`drama.role.${role}`)}</span>
                      </Link>
                    ))}
                  </div>
                </>
              ) : null}
              {s.owner.username ? (
                <div className="series-creator">
                  <Icon name="character" size={16} /> <CreatorLine handle={s.owner.username} href={`/u/${s.owner.username}`} template={t("drama.createdBy")} />
                </div>
              ) : null}
              {released ? (
                <>
                  <div className="series-section">
                    <h2>{t("drama.pickerTitle")}</h2>
                    <button type="button" className="link-button muted" onClick={() => setReverse(!reverse)}>{t(reverse ? "drama.order.oldest" : "drama.order.newest")}</button>
                  </div>
                  <div className="ep-grid">
                    {episodes.map((e) => (
                      <Link
                        key={e.id}
                        to={`/s/${id}/e/${e.idx}`}
                        className={`ep${e.locked ? " ep--locked" : ""}`}
                        aria-current={s.resumeEpisode === e.idx ? "true" : undefined}
                        aria-label={e.locked ? t("drama.episodeLocked", { n: e.idx }) : t("drama.episode", { n: e.idx })}
                      >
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
                {canUnlockAll && signedIn ? (
                  <Button size="sm" variant="secondary" onClick={() => setUnlocking(true)}>{t("drama.unlockSeries")}</Button>
                ) : null}
              </div>
              {unlocking ? <UnlockSheet series={s} episode={null} initial="series" onClose={() => setUnlocking(false)} onUnlocked={() => void q.refetch()} /> : null}
            </>
          );
        }}
      </QueryView>
    </div>
  );
}
