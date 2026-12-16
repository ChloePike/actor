import type { EpisodeCommentView, EpisodeView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, IconButton, Icon, NameLine, Sheet } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { compactNumber, relativeTime } from "../lib/format.ts";
import { usePaged } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { LikeButton } from "./Like.tsx";
import { ReportMenu } from "./Report.tsx";
import { Empty, ErrorView, ListSkeleton } from "./States.tsx";
import { Linkify } from "./Linkify.tsx";
import { TipSheet } from "./TipSheet.tsx";

/** Like, comment and tip buttons of the player rail. Likes are optimistic; counts merge through CounterShard. */
export function EpisodeLike({ episode }: { episode: EpisodeView }) {
  const t = useT();
  const [liked, setLiked] = useState(episode.liked);
  const [likes, setLikes] = useState(episode.likes);
  const like = useMutation({
    mutationFn: (on: boolean) => api(`/drama/episodes/${episode.id}/like`, { method: on ? "PUT" : "DELETE" }),
    onMutate: (on) => {
      setLiked(on);
      setLikes((n) => n + (on ? 1 : -1));
    },
    onError: (_e, on) => {
      setLiked(!on);
      setLikes((n) => n - (on ? 1 : -1));
    },
  });
  return (
    <button type="button" className="dact dact--like" aria-label={t(liked ? "drama.liked" : "drama.like")} aria-pressed={liked} onClick={() => like.mutate(!liked)}>
      <Icon name="heart" size={28} filled={liked} />
      <span>{compactNumber(likes)}</span>
    </button>
  );
}

export function EpisodeComments({ episode }: { episode: EpisodeView }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(episode.comments);
  return (
    <>
      <button type="button" className="dact" aria-label={t("drama.comments.label")} onClick={() => setOpen(true)}>
        <Icon name="comment" size={28} />
        <span>{compactNumber(count)}</span>
      </button>
      {open ? <CommentsSheet episode={episode} count={count} onCount={(d) => setCount((n) => Math.max(n + d, 0))} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function EpisodeTip({ episode }: { episode: EpisodeView }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="dact" aria-label={t("drama.tip.label")} onClick={() => setOpen(true)}>
        <Icon name="gift" size={28} />
      </button>
      {open ? <TipSheet title={t("drama.tip.title", { n: episode.idx })} path={`/drama/episodes/${episode.id}/tip`} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Comments of one episode in a bottom sheet, rendered into <body> so it keeps the app theme. */
function CommentsSheet({ episode, count, onCount, onClose }: { episode: EpisodeView; count: number; onCount: (delta: number) => void; onClose: () => void }) {
  const t = useT();
  const { me } = useSession();
  const qc = useQueryClient();
  const key = ["episode", episode.id, "comments"];
  const list = usePaged<EpisodeCommentView>(key, `/drama/episodes/${episode.id}/comments`);
  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: (body: string) => api<EpisodeCommentView>(`/drama/episodes/${episode.id}/comments`, { method: "POST", body: { text: body } }),
    onSuccess: () => {
      setText("");
      onCount(1);
      void qc.invalidateQueries({ queryKey: key });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/drama/comments/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      onCount(-1);
      void qc.invalidateQueries({ queryKey: key });
    },
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (body && !send.isPending) send.mutate(body);
  };
  return createPortal(
    <Sheet title={t("drama.comments.title", { n: episode.idx, count })} onClose={onClose}>
      <div className="ep-comments">
        {list.isPending ? (
          <ListSkeleton rows={4} avatar={32} />
        ) : list.error ? (
          <ErrorView error={list.error} onRetry={() => void list.refetch()} />
        ) : !list.items.length ? (
          <Empty icon="comment" title="drama.comments.empty" />
        ) : (
          <>
            {list.items.map((c) => (
              <div key={c.id} className="ep-comment">
                <Link to={`/u/${c.author.username}`}>
                  <Avatar src={c.author.avatar} size={32} alt={c.author.displayName} />
                </Link>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="ep-comment__head">
                    <NameLine name={c.author.displayName} verified={c.author.verified} ai={c.author.kind === "character"} />
                    <span className="muted">{relativeTime(c.createdAt)}</span>
                  </div>
                  <div dir="auto"><Linkify text={c.text} links={c.links} /></div>
                </div>
                <LikeButton path={`/drama/comments/${c.id}/like`} liked={c.liked} count={c.likes} size={18} />
                {c.mine ? (
                  <IconButton icon="delete" variant="plain" label={t("drama.comments.delete")} disabled={remove.isPending} onClick={() => remove.mutate(c.id)} />
                ) : me ? (
                  <ReportMenu subject="comment" id={c.id} />
                ) : null}
              </div>
            ))}
            <div ref={list.sentinel} />
          </>
        )}
      </div>
      {/* The board's composer pill; episode comments are text only, so no attach or voice button */}
      <form className="sui-composer ep-comments__composer" onSubmit={submit}>
        <label className="sui-composer__box">
          <input value={text} maxLength={280} dir="auto" placeholder={t("drama.comments.placeholder", { n: episode.idx })} aria-label={t("drama.comments.placeholder", { n: episode.idx })} onChange={(e) => setText(e.target.value)} />
          {text.trim() ? (
            <button type="submit" className="sui-composer__send" aria-label={t("common.send")} disabled={send.isPending}><Icon name="send" size={18} strong /></button>
          ) : null}
        </label>
      </form>
      {send.error ? <div role="alert" className="ep-comments__error">{send.error instanceof ApiError ? t(send.error.messageKey) : t("common.error.title")}</div> : null}
    </Sheet>,
    document.body,
  );
}
