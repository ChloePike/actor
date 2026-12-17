import type { PostView, ShortView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, EmptyState, Icon, IconButton, NameLine, NsfwMask, Skeleton } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, ApiError, holdPendingPosts } from "../lib/api.ts";
import { compactNumber, relativeTime } from "../lib/format.ts";
import { useEscape, usePaged } from "../lib/hooks.ts";
import { useHls } from "../lib/hls.ts";
import { useSession } from "../lib/session.tsx";
import { markViewed } from "../lib/views.ts";
import { LikeButton } from "./Like.tsx";
import { ReportMenu } from "./Report.tsx";
import { Empty } from "./States.tsx";
import { TipSheet } from "./TipSheet.tsx";
import "./shorts.css";

export type ShortsFeedKey = "following" | "for-you";

/** Following / For you over the video, with search on the right (board ShortsMobile) */
export function ShortsTabs({ feed, onChange }: { feed: ShortsFeedKey; onChange: (f: ShortsFeedKey) => void }) {
  const t = useT();
  const navigate = useNavigate();
  return (
    <div className="shorts__top">
      <div role="tablist" aria-label={t("nav.shorts")} style={{ display: "flex", gap: 20 }}>
        {(["following", "for-you"] as const).map((f) => (
          <button key={f} type="button" role="tab" className="shorts__tab" aria-selected={feed === f} onClick={() => onChange(f)}>
            {t(f === "following" ? "shorts.tabs.following" : "shorts.tabs.forYou")}
          </button>
        ))}
      </div>
      <span className="shorts__search">
        <IconButton variant="plain" icon="search" label={t("explore.search")} onClick={() => navigate("/explore")} />
      </span>
    </div>
  );
}

/** The frame of every feed state: the box (full screen on phones), and the arrows beside it on wider screens */
export function ShortsFrame({ children, plain, onStep }: { children: React.ReactNode; plain?: boolean; onStep?: (d: 1 | -1) => void }) {
  const t = useT();
  return (
    <div className="shorts">
      <div className={`shorts__box${plain ? " shorts__box--plain" : ""}`}>{children}</div>
      <div className="shorts__arrows">
        <span className="shorts__up"><IconButton icon="back" variant="outline" label={t("shorts.previous")} disabled={!onStep} onClick={() => onStep?.(-1)} /></span>
        <span className="shorts__down"><IconButton icon="back" variant="outline" label={t("shorts.next")} disabled={!onStep} onClick={() => onStep?.(1)} /></span>
      </div>
    </div>
  );
}

/**
 * Vertical swipe feed: scroll-snapped cards; only the card in view mounts its video, so a long feed keeps one
 * stream alive. Arrows and the up/down keys step through it. Mute is shared by every card.
 */
export function ShortsFeed({ items, header, hasMore, onLoadMore }: { items: ShortView[]; header: React.ReactNode; hasMore: boolean; onLoadMore: () => void }) {
  const list = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [muted, setMuted] = useState(false);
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
  const step = (d: 1 | -1) => list.current?.children[Math.min(Math.max(active + d, 0), items.length - 1)]?.scrollIntoView({ behavior: "smooth" });
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        stepRef.current(e.key === "ArrowDown" ? 1 : -1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <ShortsFrame onStep={step}>
      {header}
      <div className="shorts__list" ref={list}>
        {items.map((s, i) => (
          <div key={s.id} className="scard" data-index={i}>
            <ShortCard s={s} active={i === active} muted={muted} onMuted={setMuted} />
          </div>
        ))}
      </div>
    </ShortsFrame>
  );
}

/** The viewer runs the author: its owner (managers see the follow button, as on the profile) */
const own = (s: ShortView, viewerId: string) => s.author.id === viewerId || s.author.creator?.id === viewerId;

function ShortCard({ s, active, muted, onMuted }: { s: ShortView; active: boolean; muted: boolean; onMuted: (m: boolean) => void }) {
  const t = useT();
  const { me } = useSession();
  const media = s.media[0];
  const cover = s.short.cover ?? media?.poster ?? null;
  const [shown, setShown] = useState(false);
  const masked = s.nsfw && !!me && me.nsfwDisplay !== "show" && !shown;
  const [paused, setPaused] = useState(false);
  const [failed, setFailed] = useState(false);
  const [progress, setProgress] = useState(0);
  const [liked, setLiked] = useState(s.viewer.liked);
  const [likes, setLikes] = useState(s.counts.likes);
  const like = useMutation({
    mutationFn: (on: boolean) => api(`/posts/${s.id}/like`, { method: on ? "PUT" : "DELETE" }),
    onMutate: (on) => (setLiked(on), setLikes((n) => n + (on ? 1 : -1))),
    onError: (_e, on) => (setLiked(!on), setLikes((n) => n - (on ? 1 : -1))),
  });
  // One tap pauses, a second within the window likes instead (double-tap never unlikes)
  const [burst, setBurst] = useState(0);
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tap = () => {
    if (tapTimer.current) {
      clearTimeout(tapTimer.current);
      tapTimer.current = null;
      if (!liked) like.mutate(true);
      setBurst((n) => n + 1);
      return;
    }
    tapTimer.current = setTimeout(() => {
      tapTimer.current = null;
      setPaused((p) => !p);
    }, 250);
  };
  useEffect(() => () => void (tapTimer.current && clearTimeout(tapTimer.current)), []);
  useEffect(() => {
    if (active) return;
    setPaused(false);
    setProgress(0);
  }, [active]);
  const playing = active && !masked && !failed && !!media;
  const hasAudio = s.short.audio === "original" || (s.short.audio === "sound" && !!s.short.sound);

  return (
    <>
      <div className="scard__cover" style={{ backgroundImage: cover ? `url("${cover}")` : undefined }} />
      {playing ? (
        <>
          <ShortPlayer s={s} paused={paused} muted={muted} onMuted={onMuted} onProgress={setProgress} onFailed={() => setFailed(true)} onWatched={() => me && !own(s, me.id) && markViewed(s.id)} />
          <button type="button" className="scard__tap" aria-label={t(paused ? "drama.play" : "drama.pause")} onClick={tap} />
          {burst ? <span key={burst} className="post__burst scard__burst" aria-hidden><Icon name="heart" size={88} filled /></span> : null}
          {paused ? (
            <div className="scard__paused" aria-hidden>
              <span><Icon name="play" size={30} filled /></span>
            </div>
          ) : null}
        </>
      ) : null}
      <div className="scard__shade-b" />
      <div className="scard__shade-t" />
      <div className="scard__tools">
        {hasAudio && playing ? <IconButton variant="plain" icon={muted ? "volume-off" : "volume"} label={t(muted ? "shorts.unmute" : "shorts.mute")} onClick={() => onMuted(!muted)} /> : null}
        {me && !own(s, me.id) ? <ReportMenu subject="post" id={s.id} /> : null}
      </div>
      <div className="scard__info">
        <Link to={`/u/${s.author.username}`} style={{ display: "flex" }}>
          <NameLine name={s.author.displayName} verified={s.author.verified} ai={s.author.kind === "character"} />
        </Link>
        {s.text ? <div dir="auto">{s.text}</div> : null}
        {s.short.audio === "mute" ? null : (
          <div className="scard__sound">
            <Icon name="music" size={16} />
            {s.short.audio === "sound" && s.short.sound ? (
              <Link to={`/sounds/${s.short.sound.id}`} style={{ minWidth: 0, display: "flex" }}>
                <span>{s.short.sound.title}{s.short.sound.artist ? ` · ${s.short.sound.artist}` : ""}</span>
              </Link>
            ) : (
              <span>{t("shorts.originalSound", { name: s.author.displayName })}</span>
            )}
          </div>
        )}
      </div>
      <ShortRail s={s} liked={liked} likes={likes} onLike={() => like.mutate(!liked)} />
      <div className="scard__progress" role="progressbar" aria-label={t("drama.feed.progress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
        <div style={{ width: `${progress * 100}%` }} />
      </div>
      {masked ? (
        <div className="scard__mask">
          <NsfwMask label={t("shorts.nsfw")} onReveal={() => setShown(true)}>
            <div />
          </NsfwMask>
        </div>
      ) : failed ? (
        <div className="scard__failed">
          <LoadFailed onRetry={() => setFailed(false)} />
        </div>
      ) : null}
    </>
  );
}

/**
 * The video of the card in view, looped. HLS once transcoded (hls.js where there is no native HLS), else the original
 * mp4. With a sound the video stays muted and the sound's clip plays along from its start, restarting with each loop.
 * Autoplay with sound is refused by browsers until the page had a tap; then it falls back to muted.
 */
function ShortPlayer({ s, paused, muted, onMuted, onProgress, onFailed, onWatched }: { s: ShortView; paused: boolean; muted: boolean; onMuted: (m: boolean) => void; onProgress: (p: number) => void; onFailed: () => void; onWatched: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const media = s.media[0]!;
  const sound = s.short.audio === "sound" ? s.short.sound : null;
  const startAt = (sound?.startMs ?? 0) / 1000;
  useHls(video, media.hls ?? null, onFailed);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.muted = s.short.audio !== "original" || muted;
    if (audio.current) audio.current.muted = muted;
  }, [muted, s.short.audio]);
  useEffect(() => {
    const v = video.current;
    const a = audio.current;
    if (!v) return;
    if (paused) {
      v.pause();
      a?.pause();
      return;
    }
    v.play().then(
      () => void a?.play().catch(() => {}),
      (e: unknown) => {
        // Not allowed to start with sound: start muted, the mute button turns it on
        if (e instanceof DOMException && e.name === "NotAllowedError" && !muted) onMuted(true);
      },
    );
  }, [paused, muted, onMuted]);
  const last = useRef(0);
  const onTime = () => {
    const v = video.current;
    if (!v || !v.duration) return;
    onProgress(v.currentTime / v.duration);
    // Played two seconds: a view (post view count, the author's heat)
    if (v.currentTime >= 2) onWatched();
    // A loop restarts the clip too
    if (v.currentTime < last.current && audio.current) audio.current.currentTime = startAt;
    last.current = v.currentTime;
  };
  return (
    <>
      <video
        ref={video}
        className="scard__media"
        src={media.hls ? undefined : media.url}
        poster={s.short.cover ?? media.poster}
        playsInline
        loop
        muted
        onTimeUpdate={onTime}
        onError={media.hls ? undefined : onFailed}
      />
      {sound ? <audio ref={audio} src={sound.url} preload="auto" onLoadedMetadata={(e) => (e.currentTarget.currentTime = startAt)} /> : null}
    </>
  );
}

function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  return (
    <EmptyState title={t("shorts.failed.title")} text={t("shorts.failed.text")}>
      <Button variant="secondary" onClick={onRetry}>{t("common.retry")}</Button>
    </EmptyState>
  );
}

function ShortRail({ s, liked, likes, onLike }: { s: ShortView; liked: boolean; likes: number; onLike: () => void }) {
  const t = useT();
  const { me } = useSession();
  const [following, setFollowing] = useState(s.short.following);
  const follow = useMutation({
    mutationFn: () => api(`/accounts/${s.author.id}/follow`, { method: "PUT" }),
    onMutate: () => setFollowing(true),
    onError: () => setFollowing(false),
  });
  const [bookmarked, setBookmarked] = useState(s.viewer.bookmarked);
  const bookmark = useMutation({
    mutationFn: (on: boolean) => api(`/posts/${s.id}/bookmark`, { method: on ? "PUT" : "DELETE" }),
    onMutate: setBookmarked,
    onError: (_e, on) => setBookmarked(!on),
  });
  const [comments, setComments] = useState(false);
  const [replies, setReplies] = useState(s.counts.replies);
  const [tip, setTip] = useState(false);
  const share = () => {
    const url = `${location.origin}/p/${s.id}`;
    if (navigator.share) void navigator.share({ url }).catch(() => {});
    else void navigator.clipboard.writeText(url);
  };
  return (
    <>
      <div className="scard__rail">
        <span className="scard__avatar">
          <Link to={`/u/${s.author.username}`}>
            <Avatar src={s.author.avatar} size={44} alt={s.author.displayName} />
          </Link>
          {following || !me || own(s, me.id) ? null : (
            <button type="button" className="scard__follow" aria-label={t("common.follow")} onClick={() => follow.mutate()}>
              <Icon name="add" size={12} strong />
            </button>
          )}
        </span>
        <button type="button" className="sact sact--like" aria-label={t(liked ? "post.unlike" : "post.like")} aria-pressed={liked} onClick={onLike}>
          <Icon name="heart" size={28} filled={liked} />
          {compactNumber(Math.max(0, likes))}
        </button>
        <button type="button" className="sact" aria-label={t("shorts.comments.label")} onClick={() => setComments(true)}>
          <Icon name="comment" size={28} />
          {compactNumber(replies)}
        </button>
        <button type="button" className="sact" aria-label={t(bookmarked ? "post.unbookmark" : "post.bookmark")} aria-pressed={bookmarked} onClick={() => bookmark.mutate(!bookmarked)}>
          <Icon name="bookmark" size={28} filled={bookmarked} />
        </button>
        {s.tippable ? (
          <button type="button" className="sact" aria-label={t("shorts.tip")} onClick={() => setTip(true)}>
            <Icon name="gift" size={28} />
          </button>
        ) : null}
        <button type="button" className="sact" aria-label={t("post.share")} onClick={share}>
          <Icon name="share" size={28} />
        </button>
      </div>
      {comments ? <ShortComments s={s} count={replies} onCount={(d) => setReplies((n) => Math.max(n + d, 0))} onClose={() => setComments(false)} /> : null}
      {tip ? <TipSheet to={s.author} path={`/posts/${s.id}/tip`} onClose={() => setTip(false)} /> : null}
    </>
  );
}

/** Replies of a Short in a panel over the video (board ShortsComments); replies are posts, as everywhere */
function ShortComments({ s, count, onCount, onClose }: { s: ShortView; count: number; onCount: (d: number) => void; onClose: () => void }) {
  const t = useT();
  const { me } = useSession();
  const qc = useQueryClient();
  const key = ["post", s.id, "replies", "short"];
  const list = usePaged<PostView>(key, `/posts/${s.id}/replies`);
  const [text, setText] = useState("");
  useEscape(true, onClose);
  const send = useMutation({
    mutationFn: (body: string) => api<{ id: string }>("/posts", { method: "POST", body: { text: body, replyTo: s.id } }),
    onSuccess: () => {
      holdPendingPosts();
      setText("");
      onCount(1);
      void qc.invalidateQueries({ queryKey: key });
    },
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (body && !send.isPending) send.mutate(body);
  };
  return (
    <div className="scomments">
      <button type="button" className="scomments__scrim" aria-label={t("common.close")} onClick={onClose} />
      <div role="dialog" aria-label={t("shorts.comments.label")} className="scomments__panel">
        <div className="scomments__handle" aria-hidden />
        <div className="scomments__title">{t("shorts.comments.title", { n: count })}</div>
        <div className="scomments__list">
          {list.isPending ? (
            Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="scomment" aria-hidden>
                <Skeleton circle height={32} />
                <div className="grow stack" style={{ gap: 8 }}>
                  <Skeleton width="40%" />
                  <Skeleton width="80%" />
                </div>
              </div>
            ))
          ) : list.error ? (
            <EmptyState title={t("common.error.title")}>
              <Button variant="secondary" onClick={() => void list.refetch()}>{t("common.retry")}</Button>
            </EmptyState>
          ) : !list.items.length ? (
            <Empty icon="comment" title="shorts.comments.empty" />
          ) : (
            <>
              {list.items.map((c) => (
                <div key={c.id} className="scomment">
                  <Link to={`/u/${c.author.username}`}>
                    <Avatar src={c.author.avatar} size={32} alt="" />
                  </Link>
                  <div className="grow">
                    <div className="scomment__head">
                      <NameLine name={c.author.displayName} verified={c.author.verified} ai={c.author.kind === "character"} />
                      <span className="scomment__time">{relativeTime(c.createdAt)}</span>
                    </div>
                    <Link to={`/p/${c.id}`} style={{ display: "block" }} dir="auto">{c.text}</Link>
                  </div>
                  <LikeButton path={`/posts/${c.id}/like`} liked={c.viewer.liked} count={c.counts.likes} size={18} />
                </div>
              ))}
              <div ref={list.sentinel} />
            </>
          )}
        </div>
        {send.error ? <div role="alert" className="scomments__error">{t(send.error instanceof ApiError ? send.error.messageKey : "common.error.title")}</div> : null}
        <form className="scomments__composer" onSubmit={submit}>
          <Avatar src={me?.avatar ?? null} size={32} alt="" />
          <input className="scomments__input" value={text} maxLength={2000} dir="auto" placeholder={t("shorts.comments.placeholder")} aria-label={t("shorts.comments.placeholder")} onChange={(e) => setText(e.target.value)} />
          {text.trim() ? <IconButton type="submit" variant="plain" icon="send" label={t("common.send")} disabled={send.isPending} /> : null}
        </form>
      </div>
    </div>
  );
}

export function ShortsSkeleton({ header }: { header: React.ReactNode }) {
  const t = useT();
  return (
    <ShortsFrame>
      {header}
      <div role="status" aria-label={t("common.loading")} style={{ position: "absolute", inset: 0 }}>
        <div className="sskel__lines" aria-hidden>
          <Skeleton width={120} height={14} />
          <Skeleton width={220} height={12} />
          <Skeleton width={140} height={10} />
        </div>
        <div className="sskel__rail" aria-hidden>
          {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} circle height={40} />)}
        </div>
      </div>
    </ShortsFrame>
  );
}

/** Board ShortsEmpty: the feed failed to load */
export function ShortsFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <ShortsFrame plain>
      <LoadFailed onRetry={onRetry} />
    </ShortsFrame>
  );
}

/** Profile Shorts tab: 9:16 tiles with plays, opening the feed at that Short */
export function ShortGrid({ username }: { username: string }) {
  const t = useT();
  const { me } = useSession();
  const q = usePaged<ShortView>(["profile", username, "shorts"], `/accounts/u/${username}/shorts`);
  if (q.isPending) return <div className="short-grid" aria-hidden>{Array.from({ length: 6 }, (_, i) => <span key={i} className="short-tile" />)}</div>;
  if (q.error) return <EmptyState title={t("common.error.title")}><Button variant="secondary" onClick={() => void q.refetch()}>{t("common.retry")}</Button></EmptyState>;
  if (!q.items.length) return <EmptyState title={t("profile.empty.shorts")} />;
  return (
    <>
      <div className="short-grid">
        {q.items.map((s) => {
          const cover = s.short.cover ?? s.media[0]?.poster;
          const tile = (
            <Link to={`/shorts/${s.id}`} className="short-tile" style={{ backgroundImage: cover ? `url("${cover}")` : undefined }} aria-label={s.text.slice(0, 80) || t("shorts.title")}>
              <span className="short-tile__views"><Icon name="play" size={14} />{compactNumber(s.counts.views)}</span>
            </Link>
          );
          return s.nsfw && !!me && me.nsfwDisplay !== "show" ? <div key={s.id} style={{ aspectRatio: "9 / 16" }}><NsfwMask>{tile}</NsfwMask></div> : <span key={s.id} style={{ display: "contents" }}>{tile}</span>;
        })}
      </div>
      <div ref={q.sentinel} />
    </>
  );
}
