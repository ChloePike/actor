import type { createBrowserRouter } from "react-router";
import { BOTTOM, FULL } from "./nav.ts";

/** Switching between these is a tab change, not a page pushed on top */
const TABS = new Set([BOTTOM.home, BOTTOM.drama, BOTTOM.messages, BOTTOM.profile, "/shorts"]);

const historyIndex = () => (window.history.state as { idx?: number } | null)?.idx ?? 0;

/**
 * Board Motion "page": every push, and going back from it, runs in a view transition, so the old page moves with the
 * new one. `data-nav` on the root says which motion shell.css plays. A replace neither moves nor scrolls.
 */
export function withPageMotion(router: ReturnType<typeof createBrowserRouter>) {
  const navigate = router.navigate as (to: unknown, opts?: Record<string, unknown>) => Promise<void>;
  router.navigate = ((to: unknown, opts?: Record<string, unknown>) =>
    navigate(to, { ...opts, viewTransition: opts?.viewTransition ?? !opts?.replace, preventScrollReset: opts?.preventScrollReset ?? opts?.replace })) as typeof router.navigate;

  // A swipe back is already animated by the browser
  let swiped = false;
  window.addEventListener("popstate", (e) => (swiped = e.hasUAVisualTransition), true);

  let last = router.state.location;
  let index = historyIndex();
  // Subscribed before RouterProvider, so the attributes are set when it starts the transition
  router.subscribe(({ location, historyAction }) => {
    if (location === last) return;
    const from = last.pathname;
    const to = location.pathname;
    const back = historyIndex() < index;
    last = location;
    index = historyIndex();
    const root = document.documentElement.dataset;
    root.nav = from === to || (historyAction === "POP" && swiped) ? "none" : TABS.has(to) && (TABS.has(from) || !back) ? "fade" : back ? "back" : "push";
    // The bottom bar holds still unless one of the pages covers it
    root.navBar = FULL.test(from) || FULL.test(to) ? "moves" : "stays";
  });
  return router;
}
