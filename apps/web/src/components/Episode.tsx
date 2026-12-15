import type { DramaCadence, EpisodePlayback, PointsBalance, SeriesDetail, SeriesView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, Icon, Points, Skeleton, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, isSignedIn } from "../lib/api.ts";
import { plannedTime } from "../lib/format.ts";
import { useHls } from "../lib/hls.ts";
import { useApi } from "../lib/hooks.ts";

/**
 * An episode played to the end: counts a play, feeds the viewer's recommendations and their "Continue watching" row.
 * Best effort, so failures are ignored.
 */
export function reportWatched(seriesId: string, episode: number): void {
  if (isSignedIn()) api(`/drama/series/${seriesId}/watched`, { method: "POST", body: { episode } }).catch(() => {});
}

/** The player asks for a fresh URL before its short-lived token runs out; null once the viewer lost access */
function renewPlayback(episodeId: string): Promise<string | null> {
  return api<EpisodePlayback>(`/drama/episodes/${episodeId}/playback`).then((r) => r.hls, () => null);
}

export function EpisodePlayer({ episodeId, src, poster, controls, autoPlay, paused, onEnded, onError, onProgress, onPausedChange }: {
  episodeId: string;
  src: string;
  poster: string | null;
  controls?: boolean;
  autoPlay?: boolean;
  /** Controlled pause state, for players without native controls */
  paused?: boolean;
  onEnded?: () => void;
  onError: () => void;
  onProgress?: (fraction: number) => void;
  onPausedChange?: (paused: boolean) => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const latest = useRef({ paused, onPausedChange });
  latest.current = { paused, onPausedChange };
  useHls(ref, src, onError, () => renewPlayback(episodeId));
  // Starts playback once media is ready; browsers may refuse it until the user interacts, which shows as paused.
  const resume = () => {
    const el = ref.current;
    if (!el || latest.current.paused !== false || !el.paused) return;
    void el.play().catch(() => latest.current.onPausedChange?.(true));
  };
  useEffect(() => {
    const el = ref.current;
    if (!el || paused === undefined) return;
    if (paused) el.pause();
    else if (el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) resume();
  }, [paused]);
  return (
    <video
      ref={ref}
      className="episode__video"
      poster={poster ?? undefined}
      controls={controls}
      autoPlay={autoPlay}
      playsInline
      onCanPlay={resume}
      onEnded={onEnded}
      onTimeUpdate={(e) => onProgress?.(e.currentTarget.duration ? e.currentTarget.currentTime / e.currentTarget.duration : 0)}
    />
  );
}

/** Full-cover message over a player: load failure, locked, NSFW, next episode. */
export function EpisodeOverlay({ icon, title, text, children }: { icon: IconName; title: string; text?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="episode__overlay">
      <Icon name={icon} size={32} />
      <div className="episode__overlay-title">{title}</div>
      {text ? <div className="episode__overlay-text">{text}</div> : null}
      {children ? <div className="episode__overlay-actions">{children}</div> : null}
    </div>
  );
}

export function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  return (
    <EpisodeOverlay icon="failed" title={t("drama.loadFail.title")} text={t("drama.loadFail.text")}>
      <Button onClick={onRetry}>{t("common.retry")}</Button>
    </EpisodeOverlay>
  );
}

/**
 * Locked episode: per-episode or whole-series unlock, depending on the creator's pricing. Per-episode pricing with a
 * series price offers both.
 */
export function UnlockPanel({ seriesId, pricing, idx, price, onUnlocked }: { seriesId: string; pricing: SeriesView["pricing"]; idx: number; price: number; onUnlocked: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const seriesPrice = pricing.mode === "free" ? undefined : pricing.seriesPrice;
  const unlock = useMutation({
    mutationFn: (whole: boolean) => api(`/drama/series/${seriesId}/unlock`, { method: "POST", body: { episode: whole ? 0 : idx } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["points"] });
      void qc.invalidateQueries({ queryKey: ["series", seriesId] });
      onUnlocked();
    },
  });
  const wholeAttempt = pricing.mode === "series_only" || unlock.variables === true;
  if (unlock.error instanceof ApiError && unlock.error.code === "payment_required") {
    return <NoPoints idx={idx} whole={wholeAttempt} price={wholeAttempt ? (seriesPrice ?? price) : price} onDismiss={() => unlock.reset()} />;
  }
  const error = unlock.error ? (unlock.error instanceof ApiError ? t(unlock.error.messageKey) : t("common.error.title")) : null;
  return (
    <EpisodeOverlay
      icon="lock"
      title={t("drama.lockedTitle", { n: idx })}
      text={pricing.mode === "per_episode" ? t("drama.lockedText.perEpisode", { n: pricing.freeEpisodes }) : t("drama.lockedText.series")}
    >
      {pricing.mode === "series_only" ? null : (
        <Button disabled={unlock.isPending} onClick={() => unlock.mutate(false)}>
          {t("drama.unlockEpisode", { n: idx })} · <Points value={price} />
        </Button>
      )}
      {seriesPrice === undefined ? null : (
        <Button variant={pricing.mode === "series_only" ? "primary" : "secondary"} disabled={unlock.isPending} onClick={() => unlock.mutate(true)}>
          {t("drama.unlockSeries")} · <Points value={seriesPrice} />
        </Button>
      )}
      {error ? <div role="alert" className="episode__overlay-text">{error}</div> : null}
    </EpisodeOverlay>
  );
}

/** Unlock refused for a short balance: how much is missing, with a way to top up. */
function NoPoints({ idx, whole, price, onDismiss }: { idx: number; whole: boolean; price: number; onDismiss: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const have = balance.data?.balance;
  return (
    <EpisodeOverlay
      icon="points"
      title={t("drama.noPoints.title")}
      text={
        have === undefined ? (
          <Skeleton width={200} />
        ) : (
          t(whole ? "drama.noPoints.textSeries" : "drama.noPoints.text", { n: idx, price, balance: have, short: Math.max(price - have, 0) })
        )
      }
    >
      <Button onClick={() => navigate("/points")}>{t("drama.noPoints.topup")}</Button>
      <Button variant="secondary" onClick={onDismiss}>{t("drama.noPoints.later")}</Button>
    </EpisodeOverlay>
  );
}

const CADENCE: Record<DramaCadence, MessageKey> = {
  daily: "drama.caughtUp.cadence.daily",
  twice_weekly: "drama.caughtUp.cadence.twice_weekly",
  weekly: "drama.caughtUp.cadence.weekly",
  irregular: "drama.caughtUp.cadence.irregular",
};

/** End of the published episodes: when the next one comes out, and a follow prompt for update notifications. */
export function CaughtUp({ seriesId }: { seriesId: string }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useApi<SeriesDetail>(["series", seriesId], `/drama/series/${seriesId}`);
  const follow = useMutation({
    mutationFn: () => api(`/drama/series/${seriesId}/follow`, { method: "PUT" }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["series", seriesId] }),
  });
  const s = q.data;
  const when = !s ? null : s.nextEpisode ? t("drama.caughtUp.next", { n: s.nextEpisode.idx, time: plannedTime(s.nextEpisode.at) }) : t(s.cadence ? CADENCE[s.cadence] : "drama.caughtUp.unscheduled");
  return (
    <EpisodeOverlay
      icon="calendar"
      title={t("drama.caughtUp.title")}
      text={when === null ? <Skeleton width={200} /> : s?.following ? `${when} ${t("drama.caughtUp.notify")}` : when}
    >
      {s && !s.following ? (
        <Button disabled={follow.isPending} onClick={() => follow.mutate()}>{t("drama.caughtUp.follow")}</Button>
      ) : null}
      <Button variant="secondary" onClick={() => navigate("/drama", { state: { tab: "shelf" } })}>{t("drama.caughtUp.browse")}</Button>
    </EpisodeOverlay>
  );
}

const NEXT_DELAY_SEC = 5;

/** Shown when an episode ends: plays the next one after a countdown unless cancelled. */
export function NextUp({ idx, onPlay, onCancel }: { idx: number; onPlay: () => void; onCancel: () => void }) {
  const t = useT();
  const [left, setLeft] = useState(NEXT_DELAY_SEC);
  const play = useRef(onPlay);
  play.current = onPlay;
  useEffect(() => {
    if (left <= 0) {
      play.current();
      return;
    }
    const timer = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  return (
    <EpisodeOverlay icon="play" title={t("drama.next.title", { n: idx })} text={t("drama.next.countdown", { n: left })}>
      <Button onClick={onPlay}>{t("drama.next.now")}</Button>
      <Button variant="secondary" onClick={onCancel}>{t("drama.next.cancel")}</Button>
    </EpisodeOverlay>
  );
}
