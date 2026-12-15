import type { EpisodeCommentView, EpisodeView, PointsBalance } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, IconButton, Icon, NameLine, Points, Sheet } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { compactNumber, relativeTime } from "../lib/format.ts";
import { useApi, usePaged } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { LikeButton } from "./Like.tsx";
import { ReportMenu } from "./Report.tsx";
import { Empty, ErrorView, ListSkeleton } from "./States.tsx";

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
      {open ? <TipSheet episode={episode} onClose={() => setOpen(false)} /> : null}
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
                  <div dir="auto">{c.text}</div>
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
      <form className="ep-comments__composer" onSubmit={submit}>
        <input className="sui-field__input grow" value={text} maxLength={280} dir="auto" placeholder={t("drama.comments.placeholder", { n: episode.idx })} aria-label={t("drama.comments.placeholder", { n: episode.idx })} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" disabled={!text.trim() || send.isPending}>{t("common.send")}</Button>
      </form>
      {send.error ? <div role="alert" className="ep-comments__error">{send.error instanceof ApiError ? t(send.error.messageKey) : t("common.error.title")}</div> : null}
    </Sheet>,
    document.body,
  );
}

const TIP_AMOUNTS = [10, 50, 100, 500];

function TipSheet({ episode, onClose }: { episode: EpisodeView; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const [amount, setAmount] = useState(TIP_AMOUNTS[1]!);
  // One key per sheet: a retried send cannot tip twice.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const send = useMutation({
    mutationFn: () => api(`/drama/episodes/${episode.id}/tip`, { method: "POST", body: { points: amount }, idempotencyKey: `${idempotencyKey}:${amount}` }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["points"] });
      onClose();
    },
  });
  const short = send.error instanceof ApiError && send.error.code === "payment_required";
  return createPortal(
    <Sheet title={t("drama.tip.title", { n: episode.idx })} onClose={onClose}>
      <div className="stack" style={{ padding: "8px 20px 20px" }}>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {TIP_AMOUNTS.map((n) => (
            <Chip key={n} selected={n === amount} onClick={() => setAmount(n)}>
              <Points value={n} />
            </Chip>
          ))}
        </div>
        {balance.data ? <div className="muted">{t("points.balance")} · <Points value={balance.data.balance} /></div> : null}
        <Button block disabled={send.isPending} onClick={() => send.mutate()}>{t("drama.tip.send", { n: amount })}</Button>
        {send.error ? (
          <div role="alert" className="row">
            <span className="grow">{send.error instanceof ApiError ? t(send.error.messageKey) : t("common.error.title")}</span>
            {short ? <Button variant="secondary" size="sm" onClick={() => navigate("/points")}>{t("drama.noPoints.topup")}</Button> : null}
          </div>
        ) : null}
      </div>
    </Sheet>,
    document.body,
  );
}
