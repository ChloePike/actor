/**
 * Post views (creator heat pool, post view counts): other people's posts that stayed on screen for a second, and
 * Shorts played for two seconds. Ids are sent once per page load, in batches at most every 30 s and when the page is
 * hidden (a keepalive request, so it survives the unload).
 */
import { POST_VIEWS_MAX } from "@app/contracts";
import { useCallback, useRef } from "react";
import { api, isSignedIn } from "./api.ts";

const FLUSH_MS = 30_000;
const SEEN_MS = 1_000;
const seen = new Set<string>();
let queue: string[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

function flush(keepalive = false): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const ids = queue;
  queue = [];
  for (let i = 0; i < ids.length; i += POST_VIEWS_MAX) {
    void api("/posts/views", { method: "POST", body: { ids: ids.slice(i, i + POST_VIEWS_MAX) }, keepalive }).catch(() => {});
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && queue.length && flush(true));
  window.addEventListener("pagehide", () => queue.length && flush(true));
}

/** Counts a view of the post (once per page load); the caller leaves out the viewer's own posts */
export function markViewed(id: string): void {
  if (!isSignedIn() || seen.has(id)) return;
  seen.add(id);
  queue.push(id);
  timer ??= setTimeout(flush, FLUSH_MS);
}

const pending = new Map<Element, { id: string; timer: ReturnType<typeof setTimeout> | null }>();
let observer: IntersectionObserver | null = null;

function onScreen(e: IntersectionObserverEntry): boolean {
  // Half the post, or half the screen for posts taller than it
  return e.isIntersecting && (e.intersectionRatio >= 0.5 || e.intersectionRect.height >= window.innerHeight / 2);
}

/** Watches a post element; it counts once it has been on screen for a second. Returns the cleanup. */
export function observeView(el: Element, id: string): () => void {
  if (seen.has(id) || typeof IntersectionObserver === "undefined") return () => {};
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const p = pending.get(e.target);
        if (!p) continue;
        if (onScreen(e)) {
          p.timer ??= setTimeout(() => {
            markViewed(p.id);
            observer?.unobserve(e.target);
            pending.delete(e.target);
          }, SEEN_MS);
        } else if (p.timer) {
          clearTimeout(p.timer);
          p.timer = null;
        }
      }
    },
    { threshold: [0, 0.25, 0.5, 0.75, 1] },
  );
  pending.set(el, { id, timer: null });
  observer.observe(el);
  return () => {
    const p = pending.get(el);
    if (p?.timer) clearTimeout(p.timer);
    pending.delete(el);
    observer?.unobserve(el);
  };
}

/** Callback ref for a post element: counts a view once it has been on screen for a second, while `on` */
export function useViewRef(id: string, on: boolean): (el: Element | null) => void {
  const stop = useRef<(() => void) | null>(null);
  return useCallback(
    (el: Element | null) => {
      stop.current?.();
      stop.current = el && on ? observeView(el, id) : null;
    },
    [id, on],
  );
}
