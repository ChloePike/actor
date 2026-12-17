import { useT } from "@app/i18n/react";
import { Icon, IconButton } from "@app/ui";
import { useEffect, useReducer, useRef, useState, type RefObject } from "react";
import { formatDuration } from "../lib/format.ts";
import { useHls } from "../lib/hls.ts";
import "./player.css";

/** Controls left alone this long while playing fade out, down to the progress line */
const IDLE_MS = 2500;
const SEEK_SEC = 5;

/** The player that is playing: starting another pauses it */
let current: HTMLVideoElement | null = null;

const EVENTS = ["play", "playing", "pause", "waiting", "canplay", "ended", "seeked", "timeupdate", "volumechange", "durationchange", "emptied"] as const;

/**
 * The app's own controls over a `<video>` (boards ShortsPaused, DramaPaused): a tap plays or pauses, a round play mark
 * while paused, the 3px progress line to drag, time, sound and full screen. Place it next to the video inside a
 * positioned box, which is also what goes full screen. `onPlay` starts a video that has no source yet.
 */
export function PlayerControls({ video, onPlay, onDoubleTap }: { video: RefObject<HTMLVideoElement | null>; onPlay?: () => void; onDoubleTap?: () => void }) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLInputElement>(null);
  const tap = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [, sync] = useReducer((n: number) => n + 1, 0);
  const [idle, setIdle] = useState(false);
  const el = video.current;
  const paused = el?.paused ?? true;
  const full = !!document.fullscreenElement && document.fullscreenElement === root.current?.parentElement;

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const onEvent = (e: Event) => {
      if (e.type === "play") {
        if (current !== v) current?.pause();
        current = v;
      }
      sync();
    };
    for (const name of EVENTS) v.addEventListener(name, onEvent);
    document.addEventListener("fullscreenchange", sync);
    sync();
    return () => {
      for (const name of EVENTS) v.removeEventListener(name, onEvent);
      document.removeEventListener("fullscreenchange", sync);
      if (current === v) current = null;
      if (tap.current) clearTimeout(tap.current);
      clearTimeout(idleTimer.current);
    };
  }, [video]);

  // The line follows every frame: `timeupdate` comes about four times a second, which shows as steps
  useEffect(() => {
    let frame = 0;
    const paint = () => {
      const v = video.current;
      const at = v?.duration ? v.currentTime / v.duration : 0;
      if (bar.current) {
        bar.current.value = String(at);
        bar.current.style.setProperty("--at", String(at));
      }
      if (v && !v.paused) frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  });

  const wake = () => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setIdle(true), IDLE_MS);
  };
  const toggle = () => {
    const v = video.current;
    if (!v) return;
    wake();
    if (!v.paused) v.pause();
    else if (onPlay) onPlay();
    else void v.play().catch(() => {});
  };
  const onTap = () => {
    if (!onDoubleTap) return toggle();
    if (tap.current) {
      clearTimeout(tap.current);
      tap.current = null;
      return onDoubleTap();
    }
    tap.current = setTimeout(() => {
      tap.current = null;
      toggle();
    }, 250);
  };
  const seek = (sec: number) => {
    const v = video.current;
    if (!v?.duration) return;
    v.currentTime = Math.min(v.duration, Math.max(0, sec));
    wake();
    sync();
  };
  const fullscreen = () => {
    const box = root.current?.parentElement;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (box?.requestFullscreen) void box.requestFullscreen().catch(() => {});
    // iPhone Safari puts only the video itself in full screen
    else (video.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null)?.webkitEnterFullscreen?.();
  };
  const keys: Record<string, () => void> = {
    k: toggle,
    m: () => el && (el.muted = !el.muted),
    f: fullscreen,
    ArrowLeft: () => el && seek(el.currentTime - SEEK_SEC),
    ArrowRight: () => el && seek(el.currentTime + SEEK_SEC),
  };
  const time = formatDuration(Math.floor(el?.currentTime ?? 0) * 1000);

  return (
    <div
      ref={root}
      className="player__ui"
      data-paused={paused || undefined}
      data-idle={(idle && !paused) || undefined}
      onPointerMove={wake}
      onKeyDown={(e) => {
        // A chat bubble opens its menu on Enter; the player's keys stay in the player
        if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation();
        const run = e.metaKey || e.ctrlKey || e.altKey ? undefined : keys[e.key];
        if (!run) return;
        e.preventDefault();
        run();
      }}
    >
      <button type="button" className="player__tap" aria-label={t(paused ? "drama.play" : "drama.pause")} onClick={(e) => (e.stopPropagation(), onTap())} />
      {!paused && el && el.readyState < HTMLMediaElement.HAVE_FUTURE_DATA ? <span className="player__wait" aria-hidden /> : null}
      <span className="player__play" aria-hidden><Icon name="play" size={30} filled /></span>
      {el?.duration ? (
        <div className="player__bar" onClick={(e) => e.stopPropagation()}>
          <span className="player__time">{time} / {formatDuration(el.duration * 1000)}</span>
          <IconButton variant="plain" icon={el.muted ? "volume-off" : "volume"} label={t(el.muted ? "shorts.unmute" : "shorts.mute")} onClick={keys.m!} />
          <IconButton variant="plain" icon={full ? "fullscreen-exit" : "fullscreen"} label={t(full ? "player.exitFullscreen" : "player.fullscreen")} onClick={fullscreen} />
          <input ref={bar} className="player__seek" type="range" min={0} max={1} step="any" defaultValue={0} aria-label={t("drama.feed.progress")} aria-valuetext={time} onInput={(e) => seek(Number(e.currentTarget.value) * el.duration)} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * A video in a post or a chat: the poster until it is played, which is when the source is first requested. `hls` plays
 * where given, else `src`.
 */
export function VideoPlayer({ src, hls, poster, className, style, label, onFailed, onDoubleTap }: { src?: string; hls?: string; poster?: string; className?: string; style?: React.CSSProperties; label?: string; onFailed?: () => void; onDoubleTap?: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  useHls(video, on && hls ? hls : null, () => onFailed?.());
  // Still inside the tap, which iOS wants for sound; where hls.js attaches later, autoPlay takes over
  useEffect(() => {
    if (on) void video.current?.play().catch(() => {});
  }, [on]);
  return (
    <div className={className ? `player ${className}` : "player"} style={style}>
      <video ref={video} src={hls ? undefined : src} poster={poster} preload="none" autoPlay={on} playsInline aria-label={label} onError={hls ? undefined : onFailed} />
      <PlayerControls video={video} onPlay={on ? undefined : () => setOn(true)} onDoubleTap={onDoubleTap} />
    </div>
  );
}
