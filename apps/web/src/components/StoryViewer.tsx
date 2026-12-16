import { STORY_REACTIONS, type StoryAnswerView, type StoryReelView, type StoryView, type StoryViewerView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Dialog, Icon, IconButton, MenuRow, NameLine, NsfwMask, Sheet, Skeleton, StoryProgress, TextField } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { relativeTime, shortAge } from "../lib/format.ts";
import { shareLink } from "./AccountActions.tsx";
import { AccountRow } from "./AccountRow.tsx";
import { HighlightActions, SaveToHighlight } from "./Highlights.tsx";
import { PagedList } from "./PagedList.tsx";
import type { SharedAnswer } from "./StoryComposer.tsx";
import { Empty, ListSkeleton } from "./States.tsx";
import { StoryOverlays } from "./StoryOverlays.tsx";
import { ReportSheet } from "./Report.tsx";
import { soundCredit } from "./SoundCard.tsx";
import { TipSheet } from "./TipSheet.tsx";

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

/** Board SkStory: four empty segments, avatar and name, the reply bar; white tints because the box stays dark */
export function StorySkeleton() {
  const t = useT();
  return (
    <div className="story__chrome" role="status" aria-label={t("common.loading")}>
      <div className="story__progress story-skel__bars" aria-hidden>{[0, 1, 2, 3].map((i) => <span key={i} />)}</div>
      <div className="story-skel__head" aria-hidden><span /><span /></div>
      <div className="story-skel__reply" aria-hidden />
    </div>
  );
}

/**
 * Plays one account's reel: tap the left third to go back, elsewhere to go forward; hold to pause.
 * Images run for IMAGE_MS, videos for their own length. Leaving either end hands over to the caller
 * (previous / next account). Starts at the first unseen story. Viewers can like, vote, answer the Q&A sticker,
 * react, tip and reply; managers see views and answers and manage the Story (and, when playing a Highlight, the
 * Highlight). A Story's sound plays from its start offset for as long as the Story shows, in place of a video's own
 * audio; the mute button holds for the whole reel.
 */
export function StoryViewer({
  reel,
  highlight,
  startId,
  onSeen,
  onPrev,
  onNext,
  onDelete,
  onChanged,
}: {
  reel: StoryReelView;
  highlight?: { id: string; title: string };
  /** Story to open at; otherwise the first unseen one */
  startId?: string;
  onSeen?: (id: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onDelete: (id: string) => void;
  /** After a Highlight edit; gone = the Highlight was deleted */
  onChanged?: (gone: boolean) => void;
}) {
  const t = useT();
  const { account, items } = reel;
  const [index, setIndex] = useState(() => {
    const start = startId ? items.findIndex((s) => s.id === startId) : -1;
    return start >= 0 ? start : Math.max(0, items.findIndex((s) => !s.seen));
  });
  const [progress, setProgress] = useState(0);
  const [held, setHeld] = useState(false);
  const [ready, setReady] = useState(false);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [viewersOpen, setViewersOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [typing, setTyping] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [answersOpen, setAnswersOpen] = useState(false);
  const [tipping, setTipping] = useState(false);
  const [reporting, setReporting] = useState(false);
  // Local results of likes, votes, answers and reactions, so the reel does not refetch mid-play
  const [local, setLocal] = useState<Record<string, Partial<Local>>>({});
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [muted, setMuted] = useState(false);
  const press = useRef<{ timer: number; held: boolean } | null>(null);
  const current = items[Math.min(index, items.length - 1)]!;
  const story = { ...current, ...local[current.id] };
  const masked = story.nsfw && !revealed.has(story.id);
  const paused = held || masked || confirming || viewersOpen || menuOpen || saving || typing || answering || answersOpen || tipping || reporting || !ready;
  const question = story.overlays.some((o) => o.type === "question");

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

  const patch = (id: string, p: Partial<Local>) => setLocal((l) => ({ ...l, [id]: { ...l[id], ...p } }));
  const like = () => {
    const on = !story.liked;
    patch(story.id, { liked: on });
    api(`/stories/${story.id}/like`, { method: on ? "PUT" : "DELETE" }).catch(() => patch(story.id, { liked: !on }));
  };
  const vote = (option: number) => {
    const id = story.id;
    api<NonNullable<StoryView["poll"]>>(`/stories/${id}/vote`, { method: "POST", body: { option } }).then((poll) => patch(id, { poll }), () => undefined);
  };
  const react = (emoji: string) => {
    const id = story.id;
    const before = story.reaction;
    patch(id, { reaction: emoji });
    return api(`/stories/${id}/reaction`, { method: "PUT", body: { emoji } }).catch((e: unknown) => {
      patch(id, { reaction: before });
      throw e;
    });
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
    const a = audio.current;
    if (!a) return;
    if (paused) a.pause();
    // Refused autoplay (no recent gesture) shows as muted; the mute button then starts it.
    else void a.play().catch(() => setMuted(true));
  }, [paused, story.id, muted]);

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
      <video key={`media-${story.id}`} ref={video} className="story__media" src={videoSrc(m)} poster={m.poster} muted={!!story.sound} playsInline preload="auto" onLoadedData={() => setReady(true)} onEnded={() => goRef.current(1)} />
    ) : (
      <img key={`media-${story.id}`} className="story__media" src={m.url} alt="" draggable={false} onLoad={() => setReady(true)} onError={() => setReady(true)} />
    );

  return (
    <>
      {story.sound ? (
        <audio
          key={`sound-${story.id}`}
          ref={audio}
          src={story.sound.url}
          muted={muted}
          preload="auto"
          onLoadedMetadata={(e) => (e.currentTarget.currentTime = story.sound!.startMs / 1000)}
        />
      ) : null}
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
      {masked ? null : <StoryOverlays story={story} onVote={reel.canManage ? undefined : vote} onAnswer={reel.canManage ? undefined : () => setAnswering(true)} />}
      <div className="story__progress">
        <StoryProgress total={items.length} index={index} progress={progress} />
      </div>
      <div className="story__head">
        <Link to={`/u/${account.username}`} className="row" style={{ gap: 8, minWidth: 0 }}>
          <Avatar src={account.avatar} size={32} alt={account.displayName} />
          <NameLine name={account.displayName} verified={account.verified} ai={account.kind === "character"} />
        </Link>
        <span className="story__time">{highlight ? highlight.title : shortAge(story.createdAt)}</span>
        {story.sound ? (
          <span style={{ marginInlineStart: "auto" }}>
            <IconButton variant="plain" icon={muted ? "volume-off" : "volume"} label={t(muted ? "stories.unmute" : "stories.mute")} aria-pressed={muted} onClick={() => setMuted(!muted)} />
          </span>
        ) : null}
        {/* Board StoryOwn: one's own Story has the manage menu up here as well */}
        <span style={{ marginInlineStart: story.sound ? undefined : "auto" }}>
          {reel.canManage ? (
            <IconButton variant="plain" icon="more" label={t("common.more")} aria-haspopup="dialog" onClick={() => setMenuOpen(true)} />
          ) : (
            <IconButton variant="plain" icon="more" label={t("report.action")} aria-haspopup="dialog" onClick={() => setReporting(true)} />
          )}
        </span>
      </div>
      {story.sound ? (
        <Link to={`/sounds/${story.sound.id}`} className="story__sound">
          <Icon name="music" size={14} />
          {story.sound.title} · {soundCredit(story.sound, t)}
        </Link>
      ) : null}
      {reel.canManage ? (
        <div className="story__foot">
          {story.recentViewers?.length ? (
            <span className="story__stack" aria-hidden>
              {story.recentViewers.map((v) => <Avatar key={v.id} src={v.avatar} size={24} alt="" />)}
            </span>
          ) : null}
          <button type="button" className="story__views grow" aria-haspopup="dialog" onClick={() => setViewersOpen(true)}>
            {t("stories.views", { n: story.views ?? 0 })}
            {story.likes ? <> · {t("stories.likes", { n: story.likes })}</> : null}
          </button>
          {question ? (
            <button type="button" className="story__views" aria-haspopup="dialog" onClick={() => setAnswersOpen(true)}>
              {t("stories.answers", { n: story.answers ?? 0 })}
            </button>
          ) : null}
          <IconButton variant="plain" icon="share" label={t("post.share")} onClick={() => shareLink(`/stories/${account.username}`)} />
          {/* Same menu as the header's button; a different name keeps the two apart for assistive tech */}
          <IconButton variant="plain" icon="more" label={t("stories.manage")} aria-haspopup="dialog" onClick={() => setMenuOpen(true)} />
        </div>
      ) : (
        <ReplyBar
          key={`reply-${story.id}`}
          storyId={story.id}
          name={account.displayName}
          liked={story.liked}
          reaction={story.reaction}
          onLike={like}
          onReact={react}
          onTip={reel.tippable ? () => setTipping(true) : undefined}
          onFocus={setTyping}
        />
      )}
      {answering ? <AnswerSheet storyId={story.id} prompt={questionPrompt(story)} onSent={() => patch(story.id, { answered: true })} onClose={() => setAnswering(false)} /> : null}
      {answersOpen ? <StoryAnswers authorId={account.id} storyId={story.id} prompt={questionPrompt(story)} count={story.answers ?? 0} onClose={() => setAnswersOpen(false)} /> : null}
      {reporting ? <ReportSheet subject="story" id={story.id} onClose={() => setReporting(false)} /> : null}
      {tipping ? <TipSheet to={account} path={`/stories/${story.id}/tip`} onClose={() => setTipping(false)} /> : null}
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
            // Board StoryViewers: 40px avatar, name, and what the viewer did ("replied" over "liked")
            <Link key={v.account.id} to={`/u/${v.account.username}`} className="story-viewer">
              <Avatar src={v.account.avatar} size={40} alt="" />
              <span className="grow" style={{ minWidth: 0 }}><NameLine name={v.account.displayName} verified={v.account.verified} ai={v.account.kind === "character"} /></span>
              {v.reaction ? <span role="img" aria-label={t("stories.viewerReacted", { emoji: v.reaction })}>{v.reaction}</span> : null}
              {v.replied || v.liked ? <span className="story-viewer__did">{t(v.replied ? "stories.viewerReplied" : "stories.viewerLiked")}</span> : null}
            </Link>
          )}
        </PagedList>
      </div>
    </Sheet>,
    document.body,
  );
}

/**
 * Reply, like, react and tip, for viewers. A reply is sent as a DM to the author quoting the Story; a paid DM asks
 * once for the price, and sending again agrees to pay it. Quick reactions show while the empty reply field has focus;
 * they are not DMs (see the API). The tip button only shows for creator-program members (onTip).
 */
function ReplyBar({
  storyId,
  name,
  liked,
  reaction,
  onLike,
  onReact,
  onTip,
  onFocus,
}: {
  storyId: string;
  name: string;
  liked: boolean;
  reaction: string | null;
  onLike: () => void;
  onReact: (emoji: string) => Promise<unknown>;
  onTip?: () => void;
  onFocus: (on: boolean) => void;
}) {
  const t = useT();
  const field = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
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
      {focused && !text ? (
        <div className="story__reactions" role="group" aria-label={t("stories.react")}>
          {STORY_REACTIONS.map((e) => (
            <button
              key={e}
              type="button"
              className="story__reaction"
              aria-pressed={reaction === e}
              // Keep the field focused so the row stays put until the reaction is sent
              onPointerDown={(ev) => ev.preventDefault()}
              onClick={() => {
                field.current?.blur();
                onReact(e).then(
                  () => setNote({ key: "stories.reactionSent" }),
                  (err: unknown) => setNote({ key: err instanceof ApiError ? err.messageKey : "common.error.title" }),
                );
              }}
            >
              {e}
            </button>
          ))}
        </div>
      ) : null}
      {note ? <div className="story__note" role="status">{t(note.key, { n: note.n ?? 0 })}</div> : null}
      <input
        ref={field}
        className="story__input grow"
        value={text}
        maxLength={1000}
        placeholder={t("stories.replyTo", { name })}
        aria-label={t("stories.replyTo", { name })}
        dir="auto"
        onChange={(e) => setText(e.target.value)}
        onFocus={() => (setFocused(true), onFocus(true))}
        onBlur={() => (setFocused(false), onFocus(false))}
      />
      {text.trim() ? (
        <IconButton variant="plain" type="submit" icon="send" label={t("common.send")} disabled={busy} />
      ) : (
        <>
          <IconButton variant="plain" icon="heart" className={liked ? "sui-like-on" : undefined} label={t(liked ? "stories.unlike" : "stories.like")} aria-pressed={liked} onClick={onLike} />
          {onTip ? <IconButton variant="plain" icon="gift" label={t("stories.tip.label")} aria-haspopup="dialog" onClick={onTip} /> : null}
        </>
      )}
    </form>
  );
}

type Local = Pick<StoryView, "liked" | "poll" | "answered" | "reaction">;

const questionPrompt = (s: StoryView) => s.overlays.flatMap((o) => (o.type === "question" ? [o.prompt] : []))[0] ?? "";

/** Answer the Q&A sticker. Portaled so the sheet takes the app theme. */
function AnswerSheet({ storyId, prompt, onSent, onClose }: { storyId: string; prompt: string; onSent: () => void; onClose: () => void }) {
  const t = useT();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await api(`/stories/${storyId}/answer`, { method: "POST", body: { text: text.trim() } });
      onSent();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.messageKey : "common.error.title");
      setBusy(false);
    }
  };
  return createPortal(
    <Sheet title={prompt} label={t("stories.question.answer")} onClose={onClose}>
      <form
        className="stack"
        style={{ padding: "8px 20px 20px" }}
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <TextField label={t("stories.question.answer")} placeholder={t("stories.question.placeholder")} value={text} multiline onChange={(v) => setText(v.slice(0, 300))} />
        <span className="muted">{t("stories.question.private")}</span>
        <Button type="submit" block disabled={!text.trim() || busy}>{t("common.send")}</Button>
        {error ? <div role="alert" style={{ color: "var(--unread)" }}>{t(error)}</div> : null}
      </form>
    </Sheet>,
    document.body,
  );
}

/** Answers to the Q&A sticker (owners and managers only), most recent first; each can be shared to a new Story */
function StoryAnswers({ authorId, storyId, prompt, count, onClose }: { authorId: string; storyId: string; prompt: string; count: number; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const share = (a: StoryAnswerView) => navigate("/compose/story", { state: { answer: { authorId, storyId, responderId: a.account.id, prompt, text: a.text } satisfies SharedAnswer } });
  return createPortal(
    <Sheet title={t("stories.answers", { n: count })} onClose={onClose}>
      <div className="story-viewers">
        <PagedList<StoryAnswerView>
          queryKey={["stories", "answers", storyId]}
          path={`/stories/${storyId}/answers`}
          skeleton={<ListSkeleton rows={4} avatar={44} lines={2} />}
          empty={<Empty icon="help" title="stories.answersEmpty" />}
        >
          {(a) => (
            <AccountRow
              key={a.account.id}
              account={a.account}
              detail={a.text}
              trailing={
                <span className="stack" style={{ alignItems: "flex-end", gap: 6 }}>
                  <span className="muted" style={{ fontSize: 13 }}>{relativeTime(a.answeredAt)}</span>
                  <Button size="sm" variant="secondary" aria-label={t("stories.answerShareLabel")} onClick={() => share(a)}>{t("stories.answerShare")}</Button>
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
