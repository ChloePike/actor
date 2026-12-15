import type { Page } from "@app/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api } from "./api.ts";

/** Cursor-paginated list with an intersection-observer sentinel. */
export function usePaged<T>(key: unknown[], path: string, enabled = true) {
  const q = useInfiniteQuery({
    queryKey: key,
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api<Page<T>>(pageParam ? `${path}${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(pageParam)}` : path, { signal }),
    getNextPageParam: (last) => last.next,
  });
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage();
    }, { rootMargin: "800px" });
    io.observe(el);
    return () => io.disconnect();
  }, [q.hasNextPage, q.isFetchingNextPage, q.fetchNextPage]);
  return { ...q, items: q.data?.pages.flatMap((p) => p.items) ?? [], sentinel };
}

export function useApi<T>(key: unknown[], path: string, enabled = true) {
  return useQuery({ queryKey: key, queryFn: ({ signal }) => api<T>(path, { signal }), enabled });
}
