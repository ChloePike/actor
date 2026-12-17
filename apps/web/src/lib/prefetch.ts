import { matchRoutes, type RouteObject } from "react-router";

/** A pointer resting on a link this long is about to click it; one passing over is not */
const REST_MS = 80;
/** The screens one tap away from anywhere; their code comes once the first screen is done */
const MAIN = ["/", "/explore", "/messages", "/messages/x", "/notifications", "/shorts", "/drama", "/u/x", "/p/x"];

const MAIN_AFTER_MS = 5000;

let loading = 0;
/** Whether screen code is being fetched for a screen nobody opened yet */
export const prefetching = (): boolean => loading > 0;

function loadCode(routes: RouteObject[], path: string): void {
  for (const { route } of matchRoutes(routes, path) ?? []) {
    if (typeof route.lazy !== "function") continue;
    loading++;
    void route.lazy().catch(() => {}).finally(() => loading--);
  }
}

/**
 * Starts the next screen before it is opened: its first requests (the route's loader, which skips what is fresh) and
 * its code, when a mouse rests on a link, a finger touches one or the keyboard reaches it.
 */
export function prefetchScreens(routes: RouteObject[]): void {
  if (typeof document === "undefined" || (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = (link: HTMLAnchorElement) => {
    if (link.origin !== location.origin || link.pathname === location.pathname) return;
    for (const { route, params } of matchRoutes(routes, link.pathname) ?? []) {
      if (typeof route.loader === "function") void (route.loader as (a: { params: typeof params }) => unknown)({ params });
    }
    loadCode(routes, link.pathname);
  };
  const linkAt = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null);
  document.addEventListener("pointerover", (e) => {
    clearTimeout(timer);
    const a = e.pointerType === "mouse" ? linkAt(e) : null;
    if (a) timer = setTimeout(start, REST_MS, a);
  }, { passive: true });
  document.addEventListener("pointerdown", (e) => {
    const a = linkAt(e);
    if (a) start(a);
  }, { passive: true });
  document.addEventListener("focusin", (e) => {
    const a = linkAt(e);
    if (a?.matches(":focus-visible")) start(a);
  });
  // Well after the first screen's own requests, which would share the connection with it
  window.addEventListener("load", () => setTimeout(() => MAIN.forEach((path) => loadCode(routes, path)), MAIN_AFTER_MS), { once: true });
}
