import type { SeriesDetail } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Skeleton } from "@app/ui";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { CaughtUp, EpisodePlayer, LoadFailed, NextUp, UnlockPanel, reportWatched } from "../components/Episode.tsx";
import { EpisodeComments, EpisodeLike, EpisodeTip } from "../components/EpisodeSocial.tsx";
import { Empty, QueryView } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/** Episode player. Paid episodes arrive with a signed, expiring URL only once unlocked. */
export default function Watch() {
  const t = useT();
  const navigate = useNavigate();
  const { id = "", idx = "1" } = useParams();
  const q = useApi<SeriesDetail>(["series", id], `/drama/series/${id}`);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [endedIdx, setEndedIdx] = useState<number | null>(null);
  const n = Number(idx);
  const ep = q.data?.episodeList.find((e) => e.idx === n);
  const next = q.data?.episodeList.find((e) => e.idx === n + 1);
  return (
    <>
      <PageHeader back title={ep ? `${q.data?.title} · ${t("drama.episode", { n: ep.idx })}` : ""} />
      <QueryView
        query={q}
        skeleton={<div className="watch"><Skeleton height={480} /></div>}
        empty={() => (ep ? null : <Empty icon="shorts" title="common.notFound" />)}
      >
        {(s) =>
          ep ? (
            <div className="watch media-dark">
              {ep.locked ? <div className="episode__poster episode__poster--blur" style={{ backgroundImage: ep.poster ? `url("${ep.poster}")` : undefined }} /> : null}
              {ep.hls && failedSrc !== ep.hls ? (
                <EpisodePlayer key={`player-${ep.id}`} episodeId={ep.id} src={ep.hls} poster={ep.poster} controls autoPlay onEnded={() => {
                    setEndedIdx(ep.idx);
                    reportWatched(s.id, ep.idx);
                  }} onError={() => setFailedSrc(ep.hls)} />
              ) : null}
              {ep.locked ? (
                <UnlockPanel seriesId={s.id} pricing={s.pricing} idx={ep.idx} price={ep.price} onUnlocked={() => void q.refetch()} />
              ) : ep.hls && failedSrc === ep.hls ? (
                <LoadFailed onRetry={() => void q.refetch()} />
              ) : endedIdx === ep.idx && next ? (
                <NextUp idx={next.idx} onPlay={() => navigate(`/s/${id}/e/${next.idx}`, { replace: true })} onCancel={() => setEndedIdx(null)} />
              ) : endedIdx === ep.idx ? (
                <CaughtUp seriesId={s.id} />
              ) : null}
              <div className="watch__rail" key={`rail-${ep.id}`}>
                <EpisodeLike episode={ep} />
                <EpisodeComments episode={ep} />
                {s.tippable ? <EpisodeTip episode={ep} /> : null}
              </div>
            </div>
          ) : null
        }
      </QueryView>
    </>
  );
}
