import type { DramaCadence, EpisodePlayback, PointsBalance, SeriesDetail, SeriesView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, Icon, Points, Sheet, Skeleton, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, isSignedIn } from "../lib/api.ts";
import { plannedTime } from "../lib/format.ts";
import { useHls } from "../lib/hls.ts";
import { PlayerControls } from "./Player.tsx";
import { useApi } from "../lib/hooks.ts";

/**
 * An episode played to the end: counts a play, feeds the viewer's recommendations and their "Continue watching" row.
 * Best effort, so failures are ignored.
 */
export function reportWatched(seriesId: string, episode: number): void {
  if (isSignedIn()) api(`/drama/series/${seriesId}/watched`, { method: "POST", body: { episode } }).catch(() => {});
}

/** The first play of an episode in a player: counted against plays to the end for the studio's completion rate */
function reportStarted(episodeId: string): void {
  if (isSignedIn()) api(`/drama/episodes/${episodeId}/started`, { method: "POST" }).catch(() => {});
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
  /** Controlled pause state, for players with their own pause */
  paused?: boolean;
  onEnded?: () => void;
  onError: () => void;
  onProgress?: (fraction: number) => void;
  onPausedChange?: (paused: boolean) => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const latest = useRef({ paused, onPausedChange });
  latest.current = { paused, onPausedChange };
  const started = useRef<string | null>(null);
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
    <>
    <video
      ref={ref}
      className="episode__video"
      poster={poster ?? undefined}
      autoPlay={autoPlay}
      playsInline
      onCanPlay={resume}
      onPlaying={() => {
        if (started.current === episodeId) return;
        started.current = episodeId;
        reportStarted(episodeId);
      }}
      onEnded={onEnded}
      onTimeUpdate={(e) => onProgress?.(e.currentTarget.duration ? e.currentTarget.currentTime / e.currentTarget.duration : 0)}
    />
    {controls ? <PlayerControls video={ref} /> : null}
    </>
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

/** A template with `{name}` placeholders rendered as point amounts */
function withPoints(template: string, values: Record<string, number>): React.ReactNode {
  return template.split(/(\{\w+\})/).map((part, i) => {
    const v = /^\{(\w+)\}$/.exec(part)?.[1];
    return v !== undefined && values[v] !== undefined ? <Points key={i} value={values[v]} size={14} /> : part;
  });
}

type UnlockSeries = Pick<SeriesView, "id" | "pricing" | "episodes" | "plannedEpisodes">;
type UnlockChoice = "episode" | "series";

/**
 * Locked episode (board DramaLocked): per-episode or whole-series unlock, depending on the creator's pricing. Either
 * button opens the option sheet with that option chosen.
 */
export function UnlockPanel({ series, idx, price, onUnlocked }: { series: UnlockSeries; idx: number; price: number; onUnlocked: () => void }) {
  const t = useT();
  const [sheet, setSheet] = useState<UnlockChoice | null>(null);
  const { pricing } = series;
  const seriesPrice = pricing.mode === "free" ? undefined : pricing.seriesPrice;
  return (
    <>
      <EpisodeOverlay
        icon="lock"
        title={t("drama.lockedTitle", { n: idx })}
        text={pricing.mode === "per_episode" ? withPoints(t(seriesPrice === undefined ? "drama.lockedText.perEpisode" : "drama.lockedText.perEpisodeOrSeries", { n: pricing.freeEpisodes }), { price }) : t("drama.lockedText.series")}
      >
        {pricing.mode === "series_only" ? null : (
          <Button onClick={() => setSheet("episode")}>
            {t("drama.unlockEpisode", { n: idx })} · <Points value={price} />
          </Button>
        )}
        {seriesPrice === undefined ? null : (
          <Button variant={pricing.mode === "series_only" ? "primary" : "secondary"} onClick={() => setSheet("series")}>
            {t("drama.unlockSeries")} · <Points value={seriesPrice} />
          </Button>
        )}
      </EpisodeOverlay>
      {sheet ? <UnlockSheet series={series} episode={pricing.mode === "series_only" ? null : { idx, price }} initial={sheet} onClose={() => setSheet(null)} onUnlocked={onUnlocked} /> : null}
    </>
  );
}

/**
 * Board DramaUnlock: this episode or the whole series, with the balance, then confirm. `episode` null offers the
 * whole series only (the series page, series-only pricing). A short balance turns the sheet into board
 * DramaUnlockNoPoints.
 */
export function UnlockSheet({ series, episode, initial, onClose, onUnlocked }: {
  series: UnlockSeries;
  episode: { idx: number; price: number } | null;
  initial: UnlockChoice;
  onClose: () => void;
  onUnlocked: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { pricing } = series;
  const seriesPrice = pricing.mode === "free" ? undefined : pricing.seriesPrice;
  const [choice, setChoice] = useState<UnlockChoice>(episode ? initial : "series");
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const unlock = useMutation({
    mutationFn: (c: UnlockChoice) => api(`/drama/series/${series.id}/unlock`, { method: "POST", body: { episode: c === "series" || !episode ? 0 : episode.idx } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["points"] });
      void qc.invalidateQueries({ queryKey: ["series", series.id] });
      onClose();
      onUnlocked();
    },
  });
  const price = choice === "series" ? (seriesPrice ?? 0) : (episode?.price ?? 0);
  const have = balance.data?.balance;

  if (unlock.error instanceof ApiError && unlock.error.code === "payment_required") {
    const vars = { price, balance: have ?? 0, short: Math.max(price - (have ?? 0), 0) };
    return (
      <Sheet title={t("drama.noPoints.title")} onClose={onClose}>
        <div className="unlock-sheet__text">
          {withPoints(t(choice === "series" ? "drama.noPoints.textSeries" : "drama.noPoints.text", { n: episode?.idx ?? 0 }), vars)}
        </div>
        <div className="unlock-sheet__actions">
          <Button onClick={() => navigate("/points")}>{t("drama.noPoints.topup")}</Button>
          <Button variant="secondary" onClick={onClose}>{t("drama.noPoints.later")}</Button>
        </div>
      </Sheet>
    );
  }

  // Per-episode pricing: what the episodes still to unlock would cost one by one, over the planned length if known
  const total = Math.max(series.episodes, series.plannedEpisodes ?? 0);
  const saving = pricing.mode === "per_episode" && seriesPrice !== undefined ? (total - pricing.freeEpisodes) * pricing.pricePerEpisode - seriesPrice : 0;
  const option = (c: UnlockChoice, title: string, hint: React.ReactNode, amount: number) => (
    <label className={`unlock-option${choice === c ? " unlock-option--on" : ""}`}>
      <input type="radio" name="unlock" className="unlock-option__input" checked={choice === c} onChange={() => setChoice(c)} />
      <span className="unlock-option__text">
        <span className="unlock-option__title">{title}</span>
        <span className="unlock-option__hint">{hint}</span>
      </span>
      <span className="unlock-option__price"><Points value={amount} /></span>
      <span className="unlock-option__radio" aria-hidden />
    </label>
  );
  const error = unlock.error ? (unlock.error instanceof ApiError ? t(unlock.error.messageKey) : t("common.error.title")) : null;
  return (
    <Sheet title={t("drama.unlock.title")} onClose={onClose}>
      <div className="unlock-sheet" role="radiogroup" aria-label={t("drama.unlock.title")}>
        {episode ? option("episode", t("drama.unlockEpisode", { n: episode.idx }), t("drama.unlock.episodeHint"), episode.price) : null}
        {seriesPrice === undefined
          ? null
          : option(
              "series",
              t("drama.unlockSeries"),
              <>
                {t("drama.unlock.seriesHint", { n: series.episodes })}
                {saving > 0 ? withPoints(t("drama.unlock.saving"), { price: saving }) : null}
              </>,
              seriesPrice,
            )}
        <div className="unlock-sheet__note">
          {have === undefined ? <Skeleton width={160} /> : withPoints(t("drama.unlock.balance"), { balance: have })}
        </div>
      </div>
      {error ? <div role="alert" className="unlock-sheet__text">{error}</div> : null}
      <div className="unlock-sheet__actions">
        <Button disabled={unlock.isPending} onClick={() => unlock.mutate(choice)}>
          {t("drama.unlock.confirm")} · <Points value={price} />
        </Button>
      </div>
    </Sheet>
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
