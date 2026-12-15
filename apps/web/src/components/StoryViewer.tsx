import type { StoryReelView, StoryView, StoryViewerView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Dialog, Icon, IconButton, NameLine, NsfwMask, Sheet, Skeleton, StoryProgress } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { relativeTime } from "../lib/format.ts";
import { AccountRow } from "./AccountRow.tsx";
import { PagedList } from "./PagedList.tsx";
import { Empty, ListSkeleton } from "./States.tsx";

const IMAGE_MS = 5000;
const HOLD_MS = 200;

let hlsNative: boolean | undefined;
/** Safari plays HLS natively; elsewhere the original upload (mp4/webm) plays inline. */
function videoSrc(m: StoryView["media"]): string {
  hlsNative ??= document.createElement("video").canPlayType("application/vnd.apple.mpegurl") !== "";
  return m.hls && hlsNative ? m.hls : m.url;
}

/** Full-screen stage: 9:16 box centered on desktop, the whole viewport on mobile. Escape closes. */
export function StoryStage({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const t = useT();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="story" role="dialog" aria-modal aria-label={t("stories.title")}>
      <div className="story__box">
        {children}
        <button type="button" className="story__close" aria-label={t("common.close")} onClick={onClose}>
          <Icon name="close" size={24} />
        </button>
      </div>
    </div>
  );
}

export function StorySkeleton() {
  const t = useT();
  return (
    <div className="story__chrome" role="status" aria-label={t("common.loading")}>
      <div className="story__progress"><Skeleton height={3} /></div>
      <div className="story__head">
        <Skeleton circle height={32} />
        <Skeleton width={120} height={12} />
      </div>
    </div>
  );
}

/**
 * Plays one account's reel: tap the left third to go back, elsewhere to go forward; hold to pause.
 * Images run for IMAGE_MS, videos for their own length. Leaving either end hands over to the caller
 * (previous / next account). Starts at the first unseen story.
 */
export function StoryViewer({ reel, onSeen, onPrev, onNext, onDelete }: { reel: StoryReelView; onSeen: (id: string) => void; onPrev: () => void; onNext: () => void; onDelete: (id: string) => void }) {
  const t = useT();
  const { account, items } = reel;
  const [index, setIndex] = useState(() => Math.max(0, items.findIndex((s) => !s.seen)));
  const [progress, setProgress] = useState(0);
  const [held, setHeld] = useState(false);
  const [ready, setReady] = useState(false);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [viewersOpen, setViewersOpen] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const press = useRef<{ timer: number; held: boolean } | null>(null);
  const story = items[Math.min(index, items.length - 1)]!;
  const masked = story.nsfw && !revealed.has(story.id);
  const paused = held || masked || confirming || viewersOpen || !ready;

  const go = (step: 1 | -1) => {
    const n = index + step;
    if (n < 0) return onPrev();
    if (n >= items.length) return onNext();
    setIndex(n);
    setProgress(0);
    setReady(false);
  };
  const goRef = useRef(go);
  goRef.current = go;

  useEffect(() => {
    if (!story.seen) onSeen(story.id);
  }, [story.id]);

  useEffect(() => {
    if (paused) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const v = video.current;
      if (v) setProgress(v.duration ? v.currentTime / v.duration : 0);
      else setProgress((p) => p + (now - last) / IMAGE_MS);
      last = now;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [paused, story.id]);

  useEffect(() => {
    if (story.media.kind === "image" && progress >= 1) goRef.current(1);
  }, [progress, story.media.kind]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (paused && ready) v.pause();
    else if (!paused) {
      // Autoplay with sound can be refused without a recent gesture; fall back to muted, the next tap unmutes.
      v.play().catch(() => {
        v.muted = true;
        return v.play().catch(() => undefined);
      });
    }
  }, [paused, ready, story.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") goRef.current(-1);
      else if (e.key === "ArrowRight") goRef.current(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const release = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    press.current = null;
    if (!p) return;
    clearTimeout(p.timer);
    if (p.held) return setHeld(false);
    if (video.current?.muted) video.current.muted = false;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    if (x < 1 / 3) go(-1);
    else if (masked && x < 2 / 3) setRevealed(new Set(revealed).add(story.id));
    else go(1);
  };
  const cancel = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
    setHeld(false);
  };

  const m = story.media;
  const media =
    m.kind === "video" ? (
      <video key={story.id} ref={video} className="story__media" src={videoSrc(m)} poster={m.poster} playsInline preload="auto" onLoadedData={() => setReady(true)} onEnded={() => goRef.current(1)} />
    ) : (
      <img key={story.id} className="story__media" src={m.url} alt="" draggable={false} onLoad={() => setReady(true)} onError={() => setReady(true)} />
    );

  return (
    <>
      {story.nsfw ? <NsfwMask revealed={!masked} onReveal={() => setRevealed(new Set(revealed).add(story.id))}>{media}</NsfwMask> : media}
      <div className="story__shade" aria-hidden />
      <div
        className="story__tap"
        onPointerDown={() => {
          const p = { held: false, timer: 0 };
          p.timer = window.setTimeout(() => {
            p.held = true;
            setHeld(true);
          }, HOLD_MS);
          press.current = p;
        }}
        onPointerUp={release}
        onPointerCancel={cancel}
        onPointerLeave={cancel}
        onContextMenu={(e) => e.preventDefault()}
      />
      <div className="story__progress">
        <StoryProgress total={items.length} index={index} progress={progress} />
      </div>
      <div className="story__head">
        <Link to={`/u/${account.username}`} className="row" style={{ gap: 8, minWidth: 0 }}>
          <Avatar src={account.avatar} size={32} alt={account.displayName} />
          <NameLine name={account.displayName} verified={account.verified} ai={account.kind === "character"} />
        </Link>
        <span className="story__time">{relativeTime(story.createdAt)}</span>
      </div>
      {reel.canManage ? (
        <div className="story__foot">
          <button type="button" className="story__views grow" aria-haspopup="dialog" onClick={() => setViewersOpen(true)}>
            {t("stories.views", { n: story.views ?? 0 })}
          </button>
          <IconButton variant="plain" icon="delete" label={t("stories.delete")} onClick={() => setConfirming(true)} />
        </div>
      ) : null}
      {viewersOpen ? <StoryViewers storyId={story.id} views={story.views ?? 0} onClose={() => setViewersOpen(false)} /> : null}
      {confirming ? (
        <Dialog title={t("stories.deleteConfirm")} onClose={() => setConfirming(false)}>
          <Button onClick={() => onDelete(story.id)}>{t("stories.delete")}</Button>
          <Button variant="secondary" onClick={() => setConfirming(false)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}

/**
 * Who viewed one Story (owners and managers only). Portaled to the body so the sheet takes the app theme instead of
 * the Story stage's forced white text.
 */
function StoryViewers({ storyId, views, onClose }: { storyId: string; views: number; onClose: () => void }) {
  const t = useT();
  return createPortal(
    <Sheet title={t("stories.views", { n: views })} label={t("stories.viewers")} onClose={onClose}>
      <div className="story-viewers">
        <PagedList<StoryViewerView>
          queryKey={["stories", "viewers", storyId]}
          path={`/stories/${storyId}/viewers`}
          skeleton={<ListSkeleton rows={4} avatar={44} lines={1} />}
          empty={<Empty icon="profile" title="stories.viewersEmpty" />}
        >
          {(v) => <AccountRow key={v.account.id} account={v.account} trailing={<span className="muted" style={{ fontSize: 13 }}>{relativeTime(v.viewedAt)}</span>} />}
        </PagedList>
      </div>
    </Sheet>,
    document.body,
  );
}
