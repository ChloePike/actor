import type { Page } from "@app/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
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
  // The API drops items the viewer may not see after reading a page, so a page can be empty while more remain.
  // Keep fetching instead of showing the empty state or stalling below a sentinel that never re-enters view.
  const pages = q.data?.pages;
  const lastEmpty = !!pages?.length && !pages[pages.length - 1]!.items.length;
  useEffect(() => {
    if (lastEmpty && q.hasNextPage && !q.isFetchingNextPage && !q.error) void q.fetchNextPage();
  }, [lastEmpty, q.hasNextPage, q.isFetchingNextPage, q.error, q.fetchNextPage]);
  const items = pages?.flatMap((p) => p.items) ?? [];
  return { ...q, isPending: q.isPending || (!items.length && q.hasNextPage && !q.error), items, sentinel };
}

export function useApi<T>(key: unknown[], path: string, enabled = true) {
  return useQuery({ queryKey: key, queryFn: ({ signal }) => api<T>(path, { signal }), enabled });
}

/** `value` once it has stopped changing for `ms` */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

/** Escape closes an open dialog (the shared Dialog only closes on a backdrop click). */
export function useEscape(open: boolean, close: () => void): void {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);
}
