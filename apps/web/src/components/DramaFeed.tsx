import type { DramaFeedItem, EpisodeView, SeriesView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Icon, NameLine, Sheet, Skeleton } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { CaughtUp, EpisodeOverlay, EpisodePlayer, LoadFailed, NextUp, UnlockPanel, reportWatched } from "./Episode.tsx";
import { EpisodeComments, EpisodeLike, EpisodeTip } from "./EpisodeSocial.tsx";
import { QueryView } from "./States.tsx";

/** Dark full-height frame of the "For you" tab; the tabs float over the video as in the design. */
export function DramaFeedFrame({ header, children }: { header: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="dfeed-frame media-dark">
      <div className="dfeed-frame__header">{header}</div>
      {children}
    </div>
  );
}

/**
 * Vertical swipe feed: scroll-snapped cards, one per episode. Only the card in view mounts a player,
 * so swiping never keeps more than one stream (and one hls.js instance) alive.
 */
export function DramaFeed({ items, hasMore, onLoadMore, onRefresh }: { items: DramaFeedItem[]; hasMore: boolean; onLoadMore: () => void; onRefresh: () => void }) {
  const list = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  useEffect(() => {
    const root = list.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.index));
      },
      { root, threshold: 0.6 },
    );
    for (const card of root.children) io.observe(card);
    return () => io.disconnect();
  }, [items.length]);
  useEffect(() => {
    if (hasMore && active >= items.length - 2) onLoadMore();
  }, [active, items.length, hasMore, onLoadMore]);
  const skipTo = (i: number) => list.current?.children[i]?.scrollIntoView({ behavior: "smooth" });
  return (
    <div className="dfeed" ref={list}>
      {items.map((item, i) => (
        <div key={item.episode.id} className="dcard" data-index={i}>
          <FeedCard item={item} active={i === active} onSkip={() => skipTo(i + 1)} onRefresh={onRefresh} />
        </div>
      ))}
    </div>
  );
}

function FeedCard({ item, active, onSkip, onRefresh }: { item: DramaFeedItem; active: boolean; onSkip: () => void; onRefresh: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const { series, lead, episode } = item;
  const [nsfwShown, setNsfwShown] = useState(false);
  // Keyed by URL: a refetch signs a new URL, which clears the failure on its own.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = !!episode.hls && failedSrc === episode.hls;
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const [ended, setEnded] = useState(false);
  const [picker, setPicker] = useState(false);
  const masked = series.nsfw && !nsfwShown;
  const next = episode.idx < series.episodes ? episode.idx + 1 : null;
  const playing = active && !masked && !episode.locked && !failed && episode.hls;

  useEffect(() => {
    if (active) return;
    setEnded(false);
    setPaused(false);
    setProgress(0);
  }, [active]);

  return (
    <>
      <div className={`episode__poster${episode.locked || masked ? " episode__poster--blur" : ""}`} style={{ backgroundImage: episode.poster ? `url("${episode.poster}")` : undefined }} />
      {playing ? (
        <>
          <EpisodePlayer
            episodeId={episode.id}
            src={episode.hls!}
            poster={episode.poster}
            paused={paused || ended}
            onPausedChange={setPaused}
            onProgress={setProgress}
            onEnded={() => {
              setEnded(true);
              reportWatched(series.id, episode.idx);
            }}
            onError={() => setFailedSrc(episode.hls)}
          />
          <button type="button" className="dcard__tap" aria-label={t(paused ? "drama.play" : "drama.pause")} onClick={() => setPaused((p) => !p)} />
          {paused ? (
            <div className="dcard__paused" aria-hidden>
              <span><Icon name="play" size={32} /></span>
            </div>
          ) : null}
        </>
      ) : null}

      <FeedRail item={item} />
      <div className="dcard__info">
        <Link to={`/u/${lead.username}`}>
          <NameLine name={lead.displayName} verified={lead.verified} ai={lead.kind === "character"} />
        </Link>
        <div className="dcard__line" dir="auto">
          {t("drama.episode", { n: episode.idx })}
          {episode.title ? ` · ${episode.title}` : ""}
        </div>
      </div>
      <button type="button" className="dcard__bar" onClick={() => setPicker(true)}>
        <Icon name="play" size={18} />
        <span className="dcard__bar-title">
          {series.title} · {t("drama.episode", { n: episode.idx })}
        </span>
        <span className="dcard__bar-meta">{t("drama.feed.picker", { n: series.episodes })}</span>
        <span className="dcard__chevron"><Icon name="back" size={18} /></span>
      </button>
      <div className="dcard__progress" role="progressbar" aria-label={t("drama.feed.progress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
        <div style={{ width: `${progress * 100}%` }} />
      </div>

      {masked ? (
        <EpisodeOverlay icon="eye-off" title={t("drama.nsfw.title")} text={t("drama.nsfw.text")}>
          <Button onClick={() => setNsfwShown(true)}>{t("drama.nsfw.show")}</Button>
          <Button variant="secondary" onClick={onSkip}>{t("drama.nsfw.skip")}</Button>
        </EpisodeOverlay>
      ) : episode.locked ? (
        <UnlockPanel seriesId={series.id} pricing={series.pricing} idx={episode.idx} price={episode.price} onUnlocked={onRefresh} />
      ) : failed ? (
        <LoadFailed onRetry={onRefresh} />
      ) : ended && next ? (
        <NextUp idx={next} onPlay={() => navigate(`/s/${series.id}/e/${next}`)} onCancel={() => setEnded(false)} />
      ) : ended ? (
        <CaughtUp seriesId={series.id} />
      ) : null}

      {picker ? <EpisodePicker series={series} current={episode.idx} onClose={() => setPicker(false)} /> : null}
    </>
  );
}

function FeedRail({ item }: { item: DramaFeedItem }) {
  const t = useT();
  const { series, lead, episode } = item;
  const [following, setFollowing] = useState(series.following);
  const follow = useMutation({
    mutationFn: (on: boolean) => api(`/drama/series/${series.id}/follow`, { method: on ? "PUT" : "DELETE" }),
    onMutate: setFollowing,
    onError: (_e, on) => setFollowing(!on),
  });
  const share = () => {
    const url = `${location.origin}/s/${series.id}`;
    if (navigator.share) void navigator.share({ url });
    else void navigator.clipboard.writeText(url);
  };
  return (
    <div className="dcard__rail">
      <Link to={`/u/${lead.username}`}>
        <Avatar src={lead.avatar} size={44} alt={lead.displayName} />
      </Link>
      <EpisodeLike episode={episode} />
      <EpisodeComments episode={episode} />
      <button type="button" className="dact" aria-pressed={following} onClick={() => follow.mutate(!following)}>
        <Icon name="bookmark" size={28} filled={following} />
        <span>{t(following ? "drama.unfollow" : "drama.follow")}</span>
      </button>
      {item.tippable ? <EpisodeTip episode={episode} /> : null}
      <button type="button" className="dact" aria-label={t("post.share")} onClick={share}>
        <Icon name="share" size={28} />
      </button>
    </div>
  );
}

/** Episode grid in a bottom sheet. Rendered into <body> so it keeps the app theme, not the dark player frame. */
function EpisodePicker({ series, current, onClose }: { series: SeriesView; current: number; onClose: () => void }) {
  const t = useT();
  const q = useApi<{ episodeList: EpisodeView[] }>(["series", series.id], `/drama/series/${series.id}`);
  return createPortal(
    <Sheet title={`${series.title} · ${t("drama.pickerTitle")}`} onClose={onClose}>
      <QueryView
        query={q}
        skeleton={
          <div className="ep-grid" aria-hidden>
            {Array.from({ length: Math.min(series.episodes, 12) }, (_, i) => <Skeleton key={i} height={44} />)}
          </div>
        }
      >
        {(d) => (
          <div className="ep-grid">
            {d.episodeList.map((e) => (
              <Link key={e.id} to={`/s/${series.id}/e/${e.idx}`} className={`ep${e.locked ? " ep--locked" : ""}`} aria-current={e.idx === current ? "true" : undefined}>
                {e.idx}
                {e.locked ? <i><Icon name="lock" size={12} /></i> : null}
              </Link>
            ))}
          </div>
        )}
      </QueryView>
    </Sheet>,
    document.body,
  );
}

export function DramaFeedSkeleton() {
  const t = useT();
  return (
    <div className="dfeed" role="status" aria-label={t("common.loading")}>
      <div className="dcard">
        <div className="dcard__rail" aria-hidden>
          <Skeleton circle height={44} />
          <Skeleton circle height={32} />
          <Skeleton circle height={32} />
        </div>
        <div className="dcard__info stack" style={{ gap: 8 }} aria-hidden>
          <Skeleton width="40%" height={14} />
          <Skeleton width="75%" />
        </div>
        <div className="dcard__bar" aria-hidden>
          <Skeleton width="60%" />
        </div>
      </div>
    </div>
  );
}
