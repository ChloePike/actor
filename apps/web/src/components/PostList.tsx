import type { PostView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Fragment, useEffect, useState } from "react";
import { usePaged } from "../lib/hooks.ts";
import { PostCard, PostSkeleton, type PostVariant } from "./Post.tsx";
import { Empty, ErrorView, useFadeIn } from "./States.tsx";

/**
 * Infinite, cursor-paginated list of posts with skeleton, empty and error states. `pinned` leads the list (a
 * profile's pinned post) and is left out where the pages repeat it.
 */
export function PostList({ queryKey, path, emptyTitle, emptyText, enabled = true, variant, pinned = null }: { queryKey: unknown[]; path: string; emptyTitle: MessageKey; emptyText?: MessageKey; enabled?: boolean; variant?: PostVariant; pinned?: PostView | null }) {
  const t = useT();
  const q = usePaged<PostView>(queryKey, path, enabled);
  const online = useOnline();
  const fade = useFadeIn(q.isPending);
  if (q.isPending) return <>{Array.from({ length: 3 }, (_, i) => <PostSkeleton key={i} variant={variant} />)}</>;
  if (q.error && !q.items.length) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  const items = pinned ? [pinned, ...q.items.filter((x) => x.id !== pinned.id)] : q.items;
  if (!items.length) return <Empty icon="images" title={emptyTitle} text={emptyText} />;
  return (
    <Fragment ref={fade}>
      {items.map((p) => (
        <PostCard key={`${p.repostedBy?.id ?? ""}:${p.id}`} post={p} variant={variant} pinned={p.id === pinned?.id} />
      ))}
      <div ref={q.sentinel} />
      {q.isFetchingNextPage ? <PostSkeleton variant={variant} /> : null}
      {/* Board HomeNew: offline, or a refresh failed, while earlier posts are still on screen */}
      {!online || q.error ? (
        <div role="status" className="feed-offline">
          <span className="grow">{t("feed.offline")}</span>
          <button type="button" className="link-button" onClick={() => void q.refetch()}>{t("common.retry")}</button>
        </div>
      ) : null}
    </Fragment>
  );
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}
