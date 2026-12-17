import { useT } from "@app/i18n/react";
import { Icon } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api.ts";
import { compactNumber } from "../lib/format.ts";

/**
 * Like button of posts, replies and episode comments: PUT/DELETE on `path`, optimistic, rolled back on failure.
 * Counts are merged by CounterShard on the server, so the local count is only ever adjusted, never refetched.
 */
/** showZero: post cards show "0" like the boards; other lists hide an empty count */
export type LikeState = ReturnType<typeof useLikeState>;

/** Like state shared by the button and other ways to like (double-tap on a post's media) */
export function useLikeState(path: string, initialLiked: boolean, initialCount: number) {
  const [liked, setLiked] = useState(initialLiked);
  const [count, setCount] = useState(initialCount);
  // Board Motion: the heart pops only when the viewer likes it, not for posts that arrive liked
  const [played, setPlayed] = useState(false);
  const like = useMutation({
    // In order, so an unlike tapped while the like is still on its way counts
    scope: { id: `like:${path}` },
    mutationFn: (on: boolean) => api(path, { method: on ? "PUT" : "DELETE" }),
    onMutate: (on) => {
      setLiked(on);
      setCount((n) => n + (on ? 1 : -1));
    },
    onError: (_e, on) => {
      setLiked(!on);
      setCount((n) => n - (on ? 1 : -1));
    },
  });
  const set = (on: boolean) => {
    if (on === liked) return;
    setPlayed(true);
    like.mutate(on);
  };
  return { liked, count, played, set };
}

export function LikeButton({ path, liked: initialLiked, count: initialCount, size = 20, showZero, state }: { path: string; liked: boolean; count: number; size?: number; showZero?: boolean; state?: LikeState }) {
  const t = useT();
  const own = useLikeState(path, initialLiked, initialCount);
  const { liked, count, played, set } = state ?? own;
  return (
    <button type="button" className={played ? "post__action post__action--like is-played" : "post__action post__action--like"} aria-label={t(liked ? "post.unlike" : "post.like")} aria-pressed={liked} onClick={() => set(!liked)}>
      <Icon name="heart" size={size} filled={liked} />
      {count || showZero ? <span key={played ? count : undefined} className="post__count">{compactNumber(Math.max(0, count))}</span> : null}
    </button>
  );
}
