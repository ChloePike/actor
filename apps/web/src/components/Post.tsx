import { effectiveTier, type PostView, type PostVisibility, type PublicConfig } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Icon, MenuRow, NameLine, NsfwMask, Sheet, Skeleton, TextField, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { relativeTime } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { VISIBILITY_ICON } from "./ComposeExtras.tsx";
import { LikeButton } from "./Like.tsx";
import { SharePost } from "./SharePost.tsx";
import { PostMenu, type PostGone } from "./PostMenu.tsx";
import { QuoteCard } from "./QuoteCard.tsx";
import { TipSheet } from "./TipSheet.tsx";
import type { MessageKey } from "@app/i18n";

function Action({ icon, label, count, pressed, onClick }: { icon: IconName; label: MessageKey; count?: number; pressed?: boolean; onClick?: () => void }) {
  const t = useT();
  return (
    <button type="button" className="post__action" aria-label={t(label)} aria-pressed={pressed} onClick={onClick}>
      <Icon name={icon} size={20} />
      {count ? <span>{count.toLocaleString()}</span> : null}
    </button>
  );
}

let native: boolean | undefined;
/** Safari plays the HLS playlist; elsewhere the original mp4 plays */
const hlsNative = () => (native ??= document.createElement("video").canPlayType("application/vnd.apple.mpegurl") !== "");

/** One image or video at its own ratio; several images in a two-column grid (the first spans both rows of three). */
function Media({ post }: { post: PostView }) {
  const { me } = useSession();
  const m = post.media[0];
  if (!m) return null;
  const masked = post.nsfw && me?.nsfwDisplay !== "show";
  if (post.media.length === 1) {
    const body =
      m.kind === "video" ? (
        <video src={m.hls && hlsNative() ? m.hls : m.url} poster={m.poster} controls playsInline preload="none" />
      ) : (
        <img src={m.url} alt="" loading="lazy" decoding="async" width={m.width} height={m.height} />
      );
    return (
      <div className="post__media" style={{ aspectRatio: `${m.width || 4} / ${m.height || 5}`, maxHeight: 640 }}>
        {masked ? <NsfwMask>{body}</NsfwMask> : body}
      </div>
    );
  }
  const grid = (
    <div className={`post__grid post__grid--${post.media.length}`}>
      {post.media.map((x) => (
        <img key={x.url} src={x.url} alt="" loading="lazy" decoding="async" />
      ))}
    </div>
  );
  return <div className="post__media" style={{ aspectRatio: "16 / 10" }}>{masked ? <NsfwMask>{grid}</NsfwMask> : grid}</div>;
}

const TOKEN = /(^|[^\p{L}\p{N}_@.&])([@#])([\p{L}\p{M}\p{N}_]{1,50})/gu;

/** Post text with @mentions linked to profiles and #topics to topic pages */
function RichText({ text }: { text: string }) {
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
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ on: post.viewer.reposted, n: post.counts.reposts });
  const toggle = useMutation({
    mutationFn: (on: boolean) => api(`/posts/${post.id}/repost`, { method: on ? "PUT" : "DELETE" }),
    onMutate: (on) => setState((s) => ({ on, n: Math.max(0, s.n + (on ? 1 : -1)) })),
    onError: (_e, on) => setState((s) => ({ on: !on, n: Math.max(0, s.n + (on ? -1 : 1)) })),
  });
  const shareable = post.visibility === "public";
  const pick = (f: () => void) => () => (setOpen(false), f());
  return (
    <>
      <Action icon="repost" label={state.on ? "post.undoRepost" : "post.repost"} count={state.n} pressed={state.on} onClick={shareable || state.on ? () => setOpen(true) : undefined} />
      {open
        ? createPortal(
            <Sheet label={t("post.repostMenu")} onClose={() => setOpen(false)}>
              <MenuRow onClick={pick(() => toggle.mutate(!state.on))}>
                <span className="row"><Icon name="repost" size={18} />{t(state.on ? "post.undoRepost" : "post.repost")}</span>
              </MenuRow>
              {shareable ? (
                <MenuRow onClick={pick(() => navigate(`/compose?quote=${encodeURIComponent(post.id)}`))}>
                  <span className="row"><Icon name="edit" size={18} />{t("post.quote")}</span>
                </MenuRow>
              ) : null}
            </Sheet>,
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

/**
 * A feed item, and a reply under a post. Likes and reposts are optimistic; the server merges counts through
 * CounterShard. `tippable` (post page only) adds the tip action. `pinned`: shown as the profile's pinned post (the
 * menu then offers to unpin it).
 */
export function PostCard({ post, tippable, pinned = false }: { post: PostView; tippable?: boolean; pinned?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { me } = useSession();
  const [visibility, setVisibility] = useState<PostVisibility>(post.visibility);
  const [tipping, setTipping] = useState(false);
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
  if (gone) {
    return (
      <div className="post muted" role="status" style={{ padding: 16 }}>
        {t(`post.gone.${gone}`, { username: post.author.username ?? "" })}
      </div>
    );
  }
  return (
    <article className="post">
      {pinned ? <div className="post__boost"><Icon name="pin" size={14} /> {t("post.pinned")}</div> : null}
      {post.boosted ? <div className="post__boost">{t("post.boosted")}</div> : null}
      {post.repostedBy ? (
        <Link to={`/u/${post.repostedBy.username}`} className="post__boost row" style={{ gap: 6 }}>
          <Icon name="repost" size={14} />
          {t("post.reposted", { name: post.repostedBy.displayName })}
        </Link>
      ) : null}
      <div className="post__head">
        <Link to={`/u/${post.author.username}`}>
          <Avatar src={post.author.avatar} size={36} alt={post.author.displayName} />
        </Link>
        <Link to={`/u/${post.author.username}`} className="post__meta">
          <NameLine name={post.author.displayName} verified={post.author.verified} ai={post.author.kind === "character"} />
          <span className="post__handle">
            @{post.author.username} · {relativeTime(post.createdAt)}
            {editedAt ? <span title={new Date(editedAt).toLocaleString()}> · {t("post.edited")}</span> : null}
            {visibility !== "public" ? (
              <span title={t(`compose.visibility.${visibility}`)}>
                {" · "}
                <Icon name={VISIBILITY_ICON[visibility]} size={13} label={t(`compose.visibility.${visibility}`)} />
              </span>
            ) : null}
          </span>
          {post.location ? (
            <span className="post__handle row" style={{ gap: 4 }}>
              <Icon name="location" size={13} />
              {post.location}
            </span>
          ) : null}
        </Link>
      </div>
      {editing ? (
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
        <div className="post__text" style={{ cursor: "pointer" }} dir="auto" onClick={() => navigate(`/p/${post.id}`)}>
          <RichText text={text} />
        </div>
      ) : null}
      <Media post={post} />
      {post.quote ? <QuoteCard quote={post.quote} /> : null}
      <div className="post__actions">
        <LikeButton path={`/posts/${post.id}/like`} liked={post.viewer.liked} count={post.counts.likes} />
        <Link to={`/p/${post.id}`} className="post__action" aria-label={t("post.reply")}>
          <Icon name="comment" size={20} />
          {post.counts.replies ? <span>{post.counts.replies.toLocaleString()}</span> : null}
        </Link>
        {me ? <RepostButton post={{ ...post, visibility }} /> : <Action icon="repost" label="post.repost" count={post.counts.reposts} />}
        <Action icon="bookmark" label="post.bookmark" pressed={saved} onClick={() => bookmark.mutate(!saved)} />
        {tippable ? <Action icon="gift" label="post.tip" onClick={() => setTipping(true)} /> : null}
        <Action icon="share" label="post.share" onClick={share} />
        {me && !editing ? (
          <PostMenu post={{ ...post, visibility }} own={own} pinned={pinned} canEdit={canEdit} saved={saved} onBookmark={(on) => bookmark.mutate(on)} onEdit={() => setEditing(true)} onGone={setGone} onVisibility={setVisibility} />
        ) : null}
      </div>
      {sharing ? <SharePost postId={post.id} onClose={() => setSharing(false)} /> : null}
      {tipping ? <TipSheet title={t("post.tipTitle", { name: post.author.displayName })} path={`/posts/${post.id}/tip`} onClose={() => setTipping(false)} /> : null}
    </article>
  );
}

export function PostSkeleton() {
  return (
    <div className="post" aria-hidden>
      <div className="post__head">
        <Skeleton circle height={36} />
        <div className="grow stack" style={{ gap: 6 }}>
          <Skeleton width="30%" />
          <Skeleton width="20%" height={10} />
        </div>
      </div>
      <div className="post__text stack" style={{ gap: 6 }}>
        <Skeleton width="90%" />
        <Skeleton width="70%" />
      </div>
      <div style={{ aspectRatio: "4 / 3", background: "var(--placeholder)" }} />
      <div style={{ height: 44 }} />
    </div>
  );
}
