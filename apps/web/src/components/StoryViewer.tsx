import type { StoryReelView, StoryView, StoryViewerView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Dialog, Icon, IconButton, MenuRow, NameLine, NsfwMask, Sheet, Skeleton, StoryProgress } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { relativeTime } from "../lib/format.ts";
import { AccountRow } from "./AccountRow.tsx";
import { HighlightActions, SaveToHighlight } from "./Highlights.tsx";
import { PagedList } from "./PagedList.tsx";
import { Empty, ListSkeleton } from "./States.tsx";
import { StoryOverlays } from "./StoryOverlays.tsx";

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
 * (previous / next account). Starts at the first unseen story. Viewers can like, vote and reply; managers see
 * views and manage the Story (and, when playing a Highlight, the Highlight).
 */
export function StoryViewer({
  reel,
  highlight,
  onSeen,
  onPrev,
  onNext,
  onDelete,
  onChanged,
}: {
  reel: StoryReelView;
  highlight?: { id: string; title: string };
  onSeen?: (id: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onDelete: (id: string) => void;
  /** After a Highlight edit; gone = the Highlight was deleted */
  onChanged?: (gone: boolean) => void;
}) {
  const t = useT();
  const { account, items } = reel;
  const [index, setIndex] = useState(() => Math.max(0, items.findIndex((s) => !s.seen)));
  const [progress, setProgress] = useState(0);
  const [held, setHeld] = useState(false);
  const [ready, setReady] = useState(false);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [viewersOpen, setViewersOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [typing, setTyping] = useState(false);
  // Local results of likes and votes, so the reel does not refetch mid-play
  const [local, setLocal] = useState<Record<string, Partial<Pick<StoryView, "liked" | "poll">>>>({});
  const video = useRef<HTMLVideoElement>(null);
  const press = useRef<{ timer: number; held: boolean } | null>(null);
  const current = items[Math.min(index, items.length - 1)]!;
  const story = { ...current, ...local[current.id] };
  const masked = story.nsfw && !revealed.has(story.id);
  const paused = held || masked || confirming || viewersOpen || menuOpen || saving || typing || !ready;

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
    if (!story.seen) onSeen?.(story.id);
  }, [story.id]);

  const patch = (id: string, p: Partial<Pick<StoryView, "liked" | "poll">>) => setLocal((l) => ({ ...l, [id]: { ...l[id], ...p } }));
  const like = () => {
    const on = !story.liked;
    patch(story.id, { liked: on });
    api(`/stories/${story.id}/like`, { method: on ? "PUT" : "DELETE" }).catch(() => patch(story.id, { liked: !on }));
  };
  const vote = (option: number) => {
    const id = story.id;
    api<NonNullable<StoryView["poll"]>>(`/stories/${id}/vote`, { method: "POST", body: { option } }).then((poll) => patch(id, { poll }), () => undefined);
  };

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
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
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
      <video key={`media-${story.id}`} ref={video} className="story__media" src={videoSrc(m)} poster={m.poster} playsInline preload="auto" onLoadedData={() => setReady(true)} onEnded={() => goRef.current(1)} />
    ) : (
      <img key={`media-${story.id}`} className="story__media" src={m.url} alt="" draggable={false} onLoad={() => setReady(true)} onError={() => setReady(true)} />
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
      {masked ? null : <StoryOverlays story={story} onVote={reel.canManage ? undefined : vote} />}
      <div className="story__progress">
        <StoryProgress total={items.length} index={index} progress={progress} />
      </div>
      <div className="story__head">
        <Link to={`/u/${account.username}`} className="row" style={{ gap: 8, minWidth: 0 }}>
          <Avatar src={account.avatar} size={32} alt={account.displayName} />
          <NameLine name={account.displayName} verified={account.verified} ai={account.kind === "character"} />
        </Link>
        <span className="story__time">{highlight ? highlight.title : relativeTime(story.createdAt)}</span>
      </div>
      {reel.canManage ? (
        <div className="story__foot">
          <button type="button" className="story__views grow" aria-haspopup="dialog" onClick={() => setViewersOpen(true)}>
            {t("stories.views", { n: story.views ?? 0 })}
            {story.likes ? <> · {t("stories.likes", { n: story.likes })}</> : null}
          </button>
          <IconButton variant="plain" icon="more" label={t("stories.manage")} aria-haspopup="dialog" onClick={() => setMenuOpen(true)} />
        </div>
      ) : (
        <ReplyBar key={`reply-${story.id}`} storyId={story.id} name={account.displayName} liked={story.liked} onLike={like} onFocus={setTyping} />
      )}
      {menuOpen
        ? createPortal(
            <Sheet label={t("stories.manage")} onClose={() => setMenuOpen(false)}>
              {highlight ? (
                <HighlightActions
                  highlightId={highlight.id}
                  title={highlight.title}
                  storyId={story.id}
                  onClose={() => setMenuOpen(false)}
                  onChanged={(gone) => {
                    setMenuOpen(false);
                    onChanged?.(gone);
                  }}
                />
              ) : (
                <MenuRow onClick={() => (setMenuOpen(false), setSaving(true))}>{t("highlights.saveTo")}</MenuRow>
              )}
              <MenuRow onClick={() => (setMenuOpen(false), setConfirming(true))}>{t("stories.delete")}</MenuRow>
            </Sheet>,
            document.body,
          )
        : null}
      {saving ? <SaveToHighlight storyId={story.id} account={account} onClose={() => setSaving(false)} /> : null}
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
          {(v) => (
            <AccountRow
              key={v.account.id}
              account={v.account}
              trailing={
                <span className="row muted" style={{ gap: 6, fontSize: 13 }}>
                  {v.liked ? <span className="sui-like-on" role="img" aria-label={t("stories.viewerLiked")}><Icon name="heart" size={16} /></span> : null}
                  {v.replied ? <span>{t("stories.viewerReplied")}</span> : null}
                  {relativeTime(v.viewedAt)}
                </span>
              }
            />
          )}
        </PagedList>
      </div>
    </Sheet>,
    document.body,
  );
}

/**
 * Reply and like, for viewers. A reply is sent as a DM to the author quoting the Story; a paid DM asks once for
 * the price, and sending again agrees to pay it.
 */
function ReplyBar({ storyId, name, liked, onLike, onFocus }: { storyId: string; name: string; liked: boolean; onLike: () => void; onFocus: (on: boolean) => void }) {
  const t = useT();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [price, setPrice] = useState(0);
  const [note, setNote] = useState<{ key: MessageKey; n?: number } | null>(null);
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      await api(`/stories/${storyId}/reply`, { method: "POST", body: { text: body, clientId: crypto.randomUUID(), maxPricePoints: price } });
      setText("");
      setPrice(0);
      setNote({ key: "stories.replySent" });
    } catch (e) {
      const details = e instanceof ApiError ? (e.details as { price?: number; limit?: number } | undefined) : undefined;
      if (e instanceof ApiError && e.code === "payment_required" && details?.price) {
        setPrice(details.price);
        setNote({ key: "chat.paymentRequired", n: details.price });
      } else if (e instanceof ApiError && e.code === "chat_limit") setNote({ key: "chat.limitText", n: details?.limit ?? 0 });
      else setNote({ key: e instanceof ApiError ? e.messageKey : "common.error.title" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="story__foot story__reply"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {note ? <div className="story__note" role="status">{t(note.key, { n: note.n ?? 0 })}</div> : null}
      <input
        className="story__input grow"
        value={text}
        maxLength={1000}
        placeholder={t("stories.replyTo", { name })}
        aria-label={t("stories.replyTo", { name })}
        dir="auto"
        onChange={(e) => setText(e.target.value)}
        onFocus={() => onFocus(true)}
        onBlur={() => onFocus(false)}
      />
      {text.trim() ? (
        <IconButton variant="plain" type="submit" icon="send" label={t("common.send")} disabled={busy} />
      ) : (
        <IconButton variant="plain" icon="heart" className={liked ? "sui-like-on" : undefined} label={t(liked ? "stories.unlike" : "stories.like")} aria-pressed={liked} onClick={onLike} />
      )}
    </form>
  );
}
