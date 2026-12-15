import { effectiveTier, type PostView, type PublicConfig } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Icon, NameLine, NsfwMask, Skeleton, TextField, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { relativeTime } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { LikeButton } from "./Like.tsx";
import { PostMenu, type PostGone } from "./PostMenu.tsx";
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

function Media({ post }: { post: PostView }) {
  const { me } = useSession();
  const m = post.media[0];
  if (!m) return null;
  const body =
    m.kind === "video" ? (
      <video src={m.hls ?? m.url} poster={m.poster} controls playsInline preload="none" />
    ) : (
      <img src={m.url} alt="" loading="lazy" decoding="async" width={m.width} height={m.height} />
    );
  return (
    <div className="post__media" style={{ aspectRatio: `${m.width || 4} / ${m.height || 5}`, maxHeight: 640 }}>
      {post.nsfw && me?.nsfwDisplay !== "show" ? <NsfwMask>{body}</NsfwMask> : body}
    </div>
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
 * A feed item, and a reply under a post. Likes are optimistic; the server merges counts through CounterShard.
 * `pinned`: shown as the profile's pinned post (the menu then offers to unpin it).
 */
export function PostCard({ post, pinned = false }: { post: PostView; pinned?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const { me } = useSession();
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
  const share = () => {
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
      <div className="post__head">
        <Link to={`/u/${post.author.username}`}>
          <Avatar src={post.author.avatar} size={36} alt={post.author.displayName} />
        </Link>
        <Link to={`/u/${post.author.username}`} className="post__meta">
          <NameLine name={post.author.displayName} verified={post.author.verified} ai={post.author.kind === "character"} />
          <span className="post__handle">
            @{post.author.username} · {relativeTime(post.createdAt)}
            {editedAt ? <span title={new Date(editedAt).toLocaleString()}> · {t("post.edited")}</span> : null}
          </span>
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
        <Link to={`/p/${post.id}`} className="post__text" style={{ display: "block" }} dir="auto">
          {text}
        </Link>
      ) : null}
      <Media post={post} />
      <div className="post__actions">
        <LikeButton path={`/posts/${post.id}/like`} liked={post.viewer.liked} count={post.counts.likes} />
        <Link to={`/p/${post.id}`} className="post__action" aria-label={t("post.reply")}>
          <Icon name="comment" size={20} />
          {post.counts.replies ? <span>{post.counts.replies.toLocaleString()}</span> : null}
        </Link>
        <Action icon="repost" label="post.repost" count={post.counts.reposts} />
        <Action icon="bookmark" label="post.bookmark" pressed={saved} onClick={() => bookmark.mutate(!saved)} />
        <Action icon="share" label="post.share" onClick={share} />
        {me && !editing ? <PostMenu post={post} own={own} pinned={pinned} canEdit={canEdit} saved={saved} onBookmark={(on) => bookmark.mutate(on)} onEdit={() => setEditing(true)} onGone={setGone} /> : null}
      </div>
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
