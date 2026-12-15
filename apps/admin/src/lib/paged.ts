import type { Page } from "@app/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";

/** Cursor-paginated list; `items` is every page loaded so far. */
export function usePaged<T>(key: readonly unknown[], fetchPage: (cursor: string | undefined) => Promise<Page<T>>) {
  const q = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => fetchPage(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.next ?? undefined,
  });
  return { ...q, items: q.data?.pages.flatMap((p) => p.items) };
}

/** Adapts endpoints that page by "last id seen" and return a bare item list. */
export async function idPage<T extends { id: string }>(load: Promise<{ items: T[] }>, limit: number): Promise<Page<T>> {
  const { items } = await load;
  const last = items[items.length - 1];
  return { items, next: items.length === limit && last ? last.id : null };
}
