import type { SeriesView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Icon, Points, type IconName } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, ApiError, isSignedIn } from "../lib/api.ts";
import { useHls } from "../lib/hls.ts";

/** An episode played to the end feeds the viewer's recommendations; best effort, so failures are ignored. */
export function reportWatched(seriesId: string): void {
  if (isSignedIn()) api(`/drama/series/${seriesId}/watched`, { method: "POST" }).catch(() => {});
}

export function EpisodePlayer({ src, poster, controls, autoPlay, paused, onEnded, onError, onProgress, onPausedChange }: {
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
  useHls(ref, src, onError);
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
      onError={onError}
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

/** Locked episode: per-episode or whole-series unlock, depending on the creator's pricing. */
export function UnlockPanel({ seriesId, pricing, idx, price, onUnlocked }: { seriesId: string; pricing: SeriesView["pricing"]; idx: number; price: number; onUnlocked: () => void }) {
  const t = useT();
  const whole = pricing.mode === "series_only";
  const unlock = useMutation({
    mutationFn: () => api(`/drama/series/${seriesId}/unlock`, { method: "POST", body: { episode: whole ? 0 : idx } }),
    onSuccess: onUnlocked,
  });
  const error = unlock.error ? (unlock.error instanceof ApiError ? t(unlock.error.messageKey) : t("common.error.title")) : null;
  return (
    <EpisodeOverlay
      icon="lock"
      title={t("drama.lockedTitle", { n: idx })}
      text={pricing.mode === "per_episode" ? t("drama.lockedText.perEpisode", { n: pricing.freeEpisodes }) : t("drama.lockedText.series")}
    >
      <Button disabled={unlock.isPending} onClick={() => unlock.mutate()}>
        {whole ? t("drama.unlockSeries") : t("drama.unlockEpisode", { n: idx })} · <Points value={price} />
      </Button>
      {error ? <div role="alert" className="episode__overlay-text">{error}</div> : null}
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
