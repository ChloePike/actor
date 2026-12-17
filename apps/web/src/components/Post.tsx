import { effectiveTier, type LinkMap, type PostView, type PostVisibility, type ProfileView, type PublicConfig } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Icon, Menu, MenuRow, NameLine, NsfwMask, Skeleton, TextField, sizedImage, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { compactNumber, postTimestamp, shortAge } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { useViewRef } from "../lib/views.ts";
import { VISIBILITY_ICON } from "./ComposeExtras.tsx";
import { FollowButton } from "./AccountRow.tsx";
import { ImageViewer, morphPhoto } from "./ImageViewer.tsx";
import { Linkify } from "./Linkify.tsx";
import { LikeButton, useLikeState } from "./Like.tsx";
import { VideoPlayer } from "./Player.tsx";
import { SharePost } from "./SharePost.tsx";
import { PostSound } from "./SoundCard.tsx";
import { PostMenu, type PostGone } from "./PostMenu.tsx";
import { QuoteCard } from "./QuoteCard.tsx";
import { TipSheet } from "./TipSheet.tsx";
import type { MessageKey } from "@app/i18n";

/** Board Motion: repost turns half a turn and thickens, bookmark fills and pops, the count rolls; only after the viewer's own tap */
function Action({ icon, label, count, pressed, onClick, motion, float }: { icon: IconName; label: MessageKey; count?: number; pressed?: boolean; onClick?: (e: React.MouseEvent<HTMLElement>) => void; motion?: "repost" | "bookmark"; float?: React.ReactNode }) {
  const t = useT();
  const [played, setPlayed] = useState(false);
  const cls = `post__action${motion ? ` post__action--${motion}` : ""}${played ? " is-played" : ""}`;
  return (
    <button type="button" className={cls} aria-label={t(label)} aria-pressed={pressed} onClick={onClick ? (e) => (setPlayed(true), onClick(e)) : undefined}>
      <Icon name={icon} size={20} filled={motion === "bookmark" && pressed} strong={motion === "repost" && pressed} />
      {count !== undefined ? <span key={played ? count : undefined} className="post__count">{compactNumber(count)}</span> : null}
      {float}
    </button>
  );
}

let native: boolean | undefined;
/** Safari plays the HLS playlist; elsewhere the original mp4 plays */
const hlsNative = () => (native ??= document.createElement("video").canPlayType("application/vnd.apple.mpegurl") !== "");

/**
 * One image or video at its own ratio; several images in a two-column grid (the first spans both rows of three).
 * A tap on a picture opens the full-screen viewer; a double-tap likes the post (onDoubleTap) with a heart burst.
 */
function Media({ post, onDoubleTap }: { post: PostView; onDoubleTap?: () => void }) {
  const { me } = useSession();
  const [viewing, setViewing] = useState<number | null>(null);
  const [burst, setBurst] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const tap = useRef<{ at: number; timer: number } | null>(null);
  const m = post.media[0];
  if (!m) return null;
  // Signed-out viewers see NSFW uncovered; a signed-in viewer by their setting
  const masked = post.nsfw && !!me && me.nsfwDisplay !== "show";
  const images = post.media.filter((x) => x.kind === "image");
  const likeBurst = () => {
    if (!onDoubleTap) return;
    onDoubleTap();
    setBurst((n) => n + 1);
  };
  const photo = (i: number) => box.current?.querySelectorAll("img")[i];
  // A single tap waits for a possible second one before it opens the viewer
  const onTap = (index: number) => {
    const prev = tap.current;
    if (prev && Date.now() - prev.at < 300) {
      window.clearTimeout(prev.timer);
      tap.current = null;
      likeBurst();
      return;
    }
    tap.current = { at: Date.now(), timer: window.setTimeout(() => ((tap.current = null), morphPhoto(photo(index), () => setViewing(index))), 300) };
  };
  const overlay = (
    <>
      {burst ? <span key={burst} className="post__burst" aria-hidden><Icon name="heart" size={88} filled /></span> : null}
      {viewing !== null ? <ImageViewer images={images} thumb={photo} start={viewing} onClose={(i) => morphPhoto(photo(i), () => setViewing(null), true)} /> : null}
    </>
  );
  if (post.media.length === 1) {
    const body =
      m.kind === "video" ? (
        <VideoPlayer {...(m.hls && hlsNative() ? { hls: m.hls } : { src: m.url })} poster={m.poster} onDoubleTap={onDoubleTap ? likeBurst : undefined} />
      ) : (
        <img src={sizedImage(m.url, 1080)} srcSet={`${sizedImage(m.url, 640)} 640w, ${sizedImage(m.url, 1080)} 1080w`} sizes="(max-width: 600px) 100vw, 568px" alt="" loading="lazy" decoding="async" width={m.width} height={m.height} onClick={() => onTap(0)} style={{ cursor: "zoom-in" }} />
      );
    return (
      // Full column width, like x.com: a portrait picture is cropped to 4:5 at most, never narrowed
      <div ref={box} className="post__media" style={{ aspectRatio: Math.max((m.width || 4) / (m.height || 3), 4 / 5) }}>
        {masked ? <NsfwMask>{body}</NsfwMask> : body}
        {overlay}
      </div>
    );
  }
  const grid = (
    <div className={`post__grid post__grid--${post.media.length}`}>
      {post.media.map((x, i) => (
        <img key={x.url} src={sizedImage(x.url, 640)} alt="" loading="lazy" decoding="async" onClick={() => onTap(i)} style={{ cursor: "zoom-in" }} />
      ))}
    </div>
  );
  return <div ref={box} className="post__media" style={{ aspectRatio: "16 / 10" }}>{masked ? <NsfwMask>{grid}</NsfwMask> : grid}{overlay}</div>;
}

const TOKEN = /(^|[^\p{L}\p{N}_@.&])([@#])([\p{L}\p{M}\p{N}_]{1,50})/gu;

/** Post text with links, @mentions linked to profiles and #topics to topic pages */
function RichText({ text, links }: { text: string; links?: LinkMap }) {
  return <Linkify text={text} links={links} plain={(s) => <Tokens text={s} />} />;
}

function Tokens({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    const [, lead = "", sign, word = ""] = m;
    const valid = sign === "@" ? /^[a-z][a-z0-9_]{3,31}$/i.test(word) : /\p{L}/u.test(word);
    if (!valid) continue;
    const at = m.index + lead.length;
    out.push(text.slice(last, at));
    out.push(
      <Link key={at} to={sign === "@" ? `/u/${word.toLowerCase()}` : `/t/${encodeURIComponent(word)}`} className="post__token" onClick={(e) => e.stopPropagation()}>
        {sign}
        {word}
      </Link>,
    );
    last = at + 1 + word.length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

/** Repost or quote, picked from a small menu; only public posts can be reposted or quoted (the server refuses the rest). */
function RepostButton({ post }: { post: PostView }) {
  const t = useT();
  const navigate = useNavigate();
  const [open, setOpen] = useState<HTMLElement | null>(null);
  const [state, setState] = useState({ on: post.viewer.reposted, n: post.counts.reposts });
  const toggle = useMutation({
    mutationFn: (on: boolean) => api(`/posts/${post.id}/repost`, { method: on ? "PUT" : "DELETE" }),
    onMutate: (on) => setState((s) => ({ on, n: Math.max(0, s.n + (on ? 1 : -1)) })),
    onError: (_e, on) => setState((s) => ({ on: !on, n: Math.max(0, s.n + (on ? -1 : 1)) })),
  });
  const shareable = post.visibility === "public";
  const pick = (f: () => void) => () => (setOpen(null), f());
  return (
    <>
      <Action icon="repost" motion="repost" label={state.on ? "post.undoRepost" : "post.repost"} count={state.n} pressed={state.on} onClick={shareable || state.on ? (e) => setOpen(e.currentTarget) : undefined} />
      {open
        ? createPortal(
            <Menu anchor={open} label={t("post.repostMenu")} onClose={() => setOpen(null)}>
              <MenuRow onClick={pick(() => toggle.mutate(!state.on))}>
                <span className="row"><Icon name="repost" size={18} />{t(state.on ? "post.undoRepost" : "post.repost")}</span>
              </MenuRow>
              {shareable ? (
                <MenuRow onClick={pick(() => navigate(`/compose?quote=${encodeURIComponent(post.id)}`))}>
                  <span className="row"><Icon name="edit" size={18} />{t("post.quote")}</span>
                </MenuRow>
              ) : null}
            </Menu>,
            document.body,
          )
        : null}
    </>
  );
}

/**
 * Whether the viewer may edit this post: they post as its author (themselves or a Character they created) and their
 * tier has the edit entitlement. Agency members are not detected here; the server is the authority either way.
 */
function useCanEdit(post: PostView): boolean {
  const { me } = useSession();
  const cfg = useApi<PublicConfig>(["config"], "/config", !!me);
  if (!me || (post.author.id !== me.id && post.author.creator?.id !== me.id)) return false;
  return !!cfg.data?.tiers[String(effectiveTier(me.tier, me.verified))]?.editContent;
}

function PostEditor({ post, onDone }: { post: PostView; onDone: (text: string | null) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [text, setText] = useState(post.text);
  const save = useMutation({
    mutationFn: () => api(`/posts/${post.id}`, { method: "PATCH", body: { text } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["post", post.id] });
      onDone(text);
    },
  });
  return (
    <div className="post__text stack" style={{ gap: 8 }}>
      <TextField label={t("post.edit")} multiline value={text} onChange={setText} error={save.error ? t(save.error instanceof ApiError ? save.error.messageKey : "common.error.title") : undefined} />
      <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
        <Button variant="secondary" size="sm" onClick={() => onDone(null)}>{t("common.cancel")}</Button>
        <Button size="sm" disabled={save.isPending || text === post.text} onClick={() => save.mutate()}>{t("common.save")}</Button>
      </div>
    </div>
  );
}

export type PostVariant = "feed" | "detail" | "reply";

/** Follow button of the post page header; the follow state comes from the author's profile (often already cached). */
function DetailFollow({ post }: { post: PostView }) {
  const q = useApi<ProfileView>(["profile", post.author.username], `/accounts/u/${post.author.username}`);
  const v = q.data?.viewer;
  if (!v || v.isSelf || v.manages || v.blocking) return null;
  const state = v.following ? "following" : v.requested ? "requested" : "none";
  return <FollowButton key={state} accountId={post.author.id} initial={state} />;
}

function DetailAvatar({ post }: { post: PostView }) {
  const q = useApi<ProfileView>(["profile", post.author.username], `/accounts/u/${post.author.username}`);
  const st = q.data?.stories;
  return <Avatar src={post.author.avatar} size={40} alt={post.author.displayName} stories={st?.total} unseen={st?.unseen} />;
}

/**
 * A post in three layouts (boards Home and Post): `feed` (lists), `detail` (the post page: larger text, timestamp
 * and views line, follow button; its "more" menu goes to `menuSlot`, the page header) and `reply` (replies under a
 * post: avatar column, like and reply only). Likes and reposts are optimistic; the server merges counts through
 * CounterShard. `tippable` (post page only) adds the tip action. `pinned`: shown as the profile's pinned post (the
 * menu then offers to unpin it).
 */
export function PostCard({
  post,
  tippable,
  pinned = false,
  variant = "feed",
  menuSlot,
  replyingTo,
  onReply,
}: {
  post: PostView;
  tippable?: boolean;
  pinned?: boolean;
  variant?: PostVariant;
  menuSlot?: HTMLElement | null;
  /** Replies nested under a reply on the post page: the parent's author, shown as "Replying to @x" */
  replyingTo?: string;
  /** Post page replies: the reply action opens the reply bar for this post instead of opening it */
  onReply?: (post: PostView) => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { me } = useSession();
  const [visibility, setVisibility] = useState<PostVisibility>(post.visibility);
  const [tipping, setTipping] = useState(false);
  // Board Motion "tip": the amount floats up above the gift and fades out (600ms); the key replays it per tip
  const [tipped, setTipped] = useState<{ key: number; points: number } | null>(null);
  const [saved, setSaved] = useState(post.viewer.bookmarked);
  const [text, setText] = useState(post.text);
  const [editedAt, setEditedAt] = useState(post.editedAt);
  const [editing, setEditing] = useState(false);
  const [gone, setGone] = useState<PostGone | null>(null);
  const canEdit = useCanEdit(post);
  const own = !!me && (post.author.id === me.id || post.author.creator?.id === me.id);
  const bookmark = useMutation({
    mutationFn: (on: boolean) => api(`/posts/${post.id}/bookmark`, { method: on ? "PUT" : "DELETE" }),
    onMutate: setSaved,
    onSettled: () => qc.invalidateQueries({ queryKey: ["bookmarks"] }),
  });
  const [sharing, setSharing] = useState(false);
  const share = () => {
    if (me) return setSharing(true);
    const url = `${location.origin}/p/${post.id}`;
    if (navigator.share) void navigator.share({ url });
    else void navigator.clipboard.writeText(url);
  };
  const actionsClass = post.pending ? "post__actions post__actions--pending" : "post__actions";
  const likeState = useLikeState(`/posts/${post.id}/like`, post.viewer.liked, post.counts.likes);
  const pending = !!post.pending;
  const viewRef = useViewRef(post.id, !!me && !own && !pending);
  if (gone) {
    return (
      <div className="post muted" role="status" style={{ padding: 16 }}>
        {t(`post.gone.${gone}`, { username: post.author.username ?? "" })}
      </div>
    );
  }
  const profile = `/u/${post.author.username}`;
  const name = <NameLine name={post.author.displayName} verified={post.author.verified} ai={post.author.kind === "character"} />;
  const audience =
    visibility !== "public" ? (
      <span title={t(`compose.visibility.${visibility}`)}>
        {" · "}
        <Icon name={VISIBILITY_ICON[visibility]} size={13} label={t(`compose.visibility.${visibility}`)} />
      </span>
    ) : null;
  const edited = editedAt ? <span title={new Date(editedAt).toLocaleString()}> · {t("post.edited")}</span> : null;
  const menu =
    !editing && !pending ? (
      <PostMenu
        post={{ ...post, visibility }}
        own={own}
        pinned={pinned}
        canEdit={canEdit}
        saved={saved}
        onBookmark={(on) => bookmark.mutate(on)}
        onEdit={() => setEditing(true)}
        onGone={setGone}
        onVisibility={setVisibility}
        inline={variant === "reply"}
      />
    ) : null;
  const place = post.location ? (
    <span className="post__place">
      <Icon name="location" size={13} />
      {post.location}
    </span>
  ) : null;
  const body = editing ? (
    <PostEditor
      post={{ ...post, text }}
      onDone={(next) => {
        if (next !== null) {
          setText(next);
          setEditedAt(new Date().toISOString());
        }
        setEditing(false);
      }}
    />
  ) : text ? (
    <p className="post__text" dir="auto">
      <RichText text={text} links={post.links} />
    </p>
  ) : null;
  // The whole post opens it (x.com); links, buttons, media, text being selected and portaled sheets keep their own click
  const open = variant === "detail" || editing ? undefined : (e: React.MouseEvent<HTMLElement>) => {
    const el = e.target as Element;
    if (!e.currentTarget.contains(el) || el.closest("a, button, input, textarea, label, img, video, [role=button], [role=dialog]") || getSelection()?.toString()) return;
    if (e.metaKey || e.ctrlKey) window.open(`/p/${post.id}`, "_blank");
    else navigate(`/p/${post.id}`);
  };
  const like = <LikeButton path={`/posts/${post.id}/like`} liked={post.viewer.liked} count={post.counts.likes} showZero state={likeState} />;
  const likeByTap = me && !pending ? () => likeState.set(true) : undefined;
  const comment = onReply ? (
    <button type="button" className="post__action" aria-label={t("post.reply")} onClick={() => onReply(post)}>
      <Icon name="comment" size={20} />
    </button>
  ) : (
    <Link to={`/p/${post.id}`} className="post__action" aria-label={t("post.reply")}>
      <Icon name="comment" size={20} />
      {variant !== "reply" ? <span>{compactNumber(post.counts.replies)}</span> : null}
    </Link>
  );
  const sheets = (
    <>
      {sharing ? <SharePost
          postId={post.id}
          onClose={() => setSharing(false)}
          reposted={me && post.visibility === "public" ? post.viewer.reposted : undefined}
          toStory={!!me && post.visibility === "public" && post.media.some((x) => x.kind === "image")}
        /> : null}
      {tipping ? <TipSheet to={post.author} path={`/posts/${post.id}/tip`} onSent={(points) => setTipped({ key: Date.now(), points })} onClose={() => setTipping(false)} /> : null}
    </>
  );

  if (variant === "reply") {
    return (
      <article ref={viewRef} className={replyingTo !== undefined ? "post post--reply post--nested" : "post post--reply"} onClick={open}>
        <Link to={profile}>
          <Avatar src={post.author.avatar} size={36} alt={post.author.displayName} />
        </Link>
        <div className="grow">
          <Link to={profile} className="post__byline">
            {name}
            <span className="post__handle">
              @{post.author.username} · {shortAge(post.createdAt)}
              {edited}
              {audience}
            </span>
          </Link>
          {pending ? <div className="post__replying" role="status">{t("post.pending")}</div> : null}
          {replyingTo !== undefined ? <div className="post__replying">{t("post.replyingTo", { username: replyingTo })}</div> : null}
          {place}
          {body}
          <Media post={post} onDoubleTap={likeByTap} />
          {post.quote ? <QuoteCard quote={post.quote} /> : null}
          <div className={actionsClass} inert={pending}>
            {like}
            {comment}
            {menu ? <span className="post__more">{menu}</span> : null}
          </div>
        </div>
        {sheets}
      </article>
    );
  }

  const detail = variant === "detail";
  return (
    <article ref={viewRef} className={detail ? "post post--detail" : "post post--link"} onClick={open}>
      {pinned ? <div className="post__boost"><Icon name="pin" size={14} /> {t("post.pinned")}</div> : null}
      {post.boosted ? <div className="post__boost">{t("post.boosted")}</div> : null}
      {pending ? <div className="post__boost" role="status">{t("post.pending")}</div> : null}
      {post.repostedBy ? (
        <Link to={`/u/${post.repostedBy.username}`} className="post__boost row" style={{ gap: 6 }}>
          <Icon name="repost" size={14} />
          {t("post.reposted", { name: post.repostedBy.displayName })}
        </Link>
      ) : null}
      {detail ? (
        <div className="post__head">
          <Link to={profile}>
            <DetailAvatar post={post} />
          </Link>
          <Link to={profile} className="post__meta">
            {name}
            <span className="post__handle">@{post.author.username}</span>
          </Link>
          {me ? <DetailFollow post={post} /> : null}
        </div>
      ) : (
        <div className="post__head">
          <Link to={profile}>
            <Avatar src={post.author.avatar} size={36} alt={post.author.displayName} />
          </Link>
          <Link to={profile} className="post__byline">
            {name}
            <span className="post__handle">
              @{post.author.username} · {shortAge(post.createdAt)}
              {edited}
              {audience}
            </span>
          </Link>
          {menu}
        </div>
      )}
      {place}
      {body}
      <Media post={post} onDoubleTap={likeByTap} />
      {post.sound ? <PostSound sound={post.sound} /> : null}
      {post.quote ? <QuoteCard quote={post.quote} /> : null}
      {detail ? (
        <div className="post__stamp">
          {postTimestamp(post.createdAt)}
          {edited}
          {audience}
          {post.counts.views ? (
            <>
              {" · "}
              <b>{compactNumber(post.counts.views)}</b> {t("post.views")}
            </>
          ) : null}
        </div>
      ) : null}
      <div className={actionsClass} inert={pending}>
        {like}
        {comment}
        {me ? <RepostButton post={{ ...post, visibility }} /> : <Action icon="repost" label="post.repost" count={post.counts.reposts} />}
        <Action icon="bookmark" motion="bookmark" label="post.bookmark" pressed={saved} onClick={() => bookmark.mutate(!saved)} />
        {tippable ? <Action icon="gift" label="post.tip" onClick={() => setTipping(true)} float={tipped ? <span key={tipped.key} className="post__float" aria-hidden>+{tipped.points}</span> : null} /> : null}
        <Action icon="share" label="post.share" onClick={share} />
      </div>
      {detail && menu && menuSlot ? createPortal(menu, menuSlot) : null}
      {sheets}
    </article>
  );
}

export function PostSkeleton({ variant = "feed" }: { variant?: PostVariant }) {
  // Board SkPost: reply rows (avatar 36, name and two lines); the detail adds the post above them
  const reply = (indent = false, key?: number) => (
    <div key={key} className="post-skel__reply" style={indent ? { paddingLeft: 62 } : undefined} aria-hidden>
      <Skeleton circle height={36} />
      <span className="grow stack" style={{ gap: 10 }}><Skeleton width="35%" height={12} /><Skeleton width="85%" height={10} /><Skeleton width="50%" height={10} /></span>
    </div>
  );
  if (variant === "reply") return reply();
  if (variant === "detail") {
    return (
      <div aria-hidden>
        <div className="row" style={{ padding: "12px 16px" }}>
          <Skeleton circle height={40} />
          <span className="grow stack" style={{ gap: 10 }}><Skeleton width="35%" height={12} /><Skeleton width="25%" height={10} /></span>
        </div>
        <div className="stack" style={{ gap: 12, padding: "4px 16px 12px" }}>
          <Skeleton width="95%" height={16} />
          <Skeleton width="70%" height={16} />
          <span className="post-skel__media" />
        </div>
        <div style={{ height: 1, background: "var(--line)" }} />
        {[false, true, false].map((indent, i) => reply(indent, i))}
      </div>
    );
  }
  // Board SkHome: avatar and a 120px name bar, two text bars, a 4:3 media block
  return (
    <div className="post-skel" aria-hidden>
      <div className="row" style={{ gap: 10 }}>
        <Skeleton circle height={36} />
        <Skeleton width={120} height={12} />
      </div>
      <Skeleton width="90%" height={12} />
      <Skeleton width="60%" height={12} />
      <span className="post-skel__media" />
    </div>
  );
}

