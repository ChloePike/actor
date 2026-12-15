import { useT } from "@app/i18n/react";
import { Icon } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api.ts";

/**
 * Like button of posts, replies and episode comments: PUT/DELETE on `path`, optimistic, rolled back on failure.
 * Counts are merged by CounterShard on the server, so the local count is only ever adjusted, never refetched.
 */
export function LikeButton({ path, liked: initialLiked, count: initialCount, size = 20 }: { path: string; liked: boolean; count: number; size?: number }) {
  const t = useT();
  const [liked, setLiked] = useState(initialLiked);
  const [count, setCount] = useState(initialCount);
  const like = useMutation({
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
  return (
    <button type="button" className="post__action post__action--like" aria-label={t(liked ? "post.unlike" : "post.like")} aria-pressed={liked} onClick={() => like.mutate(!liked)}>
      <Icon name="heart" size={size} filled={liked} />
      {count ? <span>{count.toLocaleString()}</span> : null}
    </button>
  );
}
