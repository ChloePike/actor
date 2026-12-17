import { usePaged } from "../lib/hooks.ts";
import { ErrorView } from "./States.tsx";

/** Infinite cursor-paginated list; the caller supplies the skeleton, the empty state and the row renderer. */
export function PagedList<T>({ queryKey, path, skeleton, empty, children }: { queryKey: unknown[]; path: string; skeleton: React.ReactNode; empty: React.ReactNode; children: (item: T, index: number) => React.ReactNode }) {
  const q = usePaged<T>(queryKey, path);
  if (q.isPending) return <>{skeleton}</>;
  if (q.error && !q.items.length) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.items.length) return <>{empty}</>;
  return (
    <>
      {q.items.map(children)}
      <div ref={q.sentinel} />
      {q.isFetchingNextPage ? skeleton : null}
      {q.error ? <ErrorView error={q.error} onRetry={() => void q.refetch()} /> : null}
    </>
  );
}
