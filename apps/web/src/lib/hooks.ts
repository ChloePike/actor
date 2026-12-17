import type { Page } from "@app/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { apiQuery, pagedQuery } from "./queries.ts";

/** Cursor-paginated list with an intersection-observer sentinel. */
export function usePaged<T>(key: unknown[], path: string, enabled = true) {
  const q = useInfiniteQuery({ ...pagedQuery<T>(key, path), enabled });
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
  return useQuery({ ...apiQuery<T>(key, path), enabled });
}

/** Whether a media query matches now */
export function useMedia(query: string): boolean {
  const subscribe = useCallback((l: () => void) => {
    const m = window.matchMedia(query);
    m.addEventListener("change", l);
    return () => m.removeEventListener("change", l);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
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
