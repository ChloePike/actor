import type { PostView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { usePaged } from "../lib/hooks.ts";
import { PostCard, PostSkeleton, type PostVariant } from "./Post.tsx";
import { Empty, ErrorView } from "./States.tsx";

/** Infinite, cursor-paginated list of posts with skeleton, empty and error states. */
export function PostList({ queryKey, path, emptyTitle, emptyText, enabled = true, variant }: { queryKey: unknown[]; path: string; emptyTitle: MessageKey; emptyText?: MessageKey; enabled?: boolean; variant?: PostVariant }) {
  const q = usePaged<PostView>(queryKey, path, enabled);
  if (q.isPending) return <>{Array.from({ length: 3 }, (_, i) => <PostSkeleton key={i} variant={variant} />)}</>;
  if (q.error) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.items.length) return <Empty icon="images" title={emptyTitle} text={emptyText} />;
  return (
    <>
      {q.items.map((p) => (
        <PostCard key={`${p.repostedBy?.id ?? ""}:${p.id}`} post={p} variant={variant} />
      ))}
      <div ref={q.sentinel} />
      {q.isFetchingNextPage ? <PostSkeleton variant={variant} /> : null}
    </>
  );
}
