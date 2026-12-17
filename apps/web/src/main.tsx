import "@app/ui/styles.css";
import "./components/components.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { setImageOrigin } from "@app/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createPath } from "react-router";
import { RouterProvider } from "react-router/dom";
import { LocaleRoot } from "./app/LocaleSwitch.tsx";
import { router } from "./app/routes.tsx";
import { captureInvite } from "./lib/invite.ts";
import { prefetching } from "./lib/prefetch.ts";
import { queryClient } from "./lib/query.ts";

setImageOrigin(import.meta.env.VITE_MEDIA_ORIGIN);
import { SessionProvider } from "./lib/session.tsx";

// Crawler text injected by the edge Worker is not needed once the app runs.
document.getElementById("seo")?.remove();
try {
  sessionStorage.removeItem("entryRetry");
} catch {
  /* storage unavailable */
}
captureInvite();

// After a deploy the static assets hold only the new build, so a chunk of the old one 404s: load the new build once, on
// the page being opened (the address bar still shows the one before)
window.addEventListener("vite:preloadError", (e) => {
  // A chunk fetched ahead: the page in use stays, the click on the link loads the new build
  if (prefetching() && !router.state.navigation.location) return;
  const last = Number(sessionStorage.getItem("preloadReload"));
  if (Date.now() - last < 60_000) return;
  e.preventDefault();
  sessionStorage.setItem("preloadReload", String(Date.now()));
  const to = router.state.navigation.location;
  if (to) location.assign(createPath(to));
  else location.reload();
});

if ("serviceWorker" in navigator && import.meta.env.PROD) void navigator.serviceWorker.register("/sw.js");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LocaleRoot>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <RouterProvider router={router} />
        </SessionProvider>
      </QueryClientProvider>
    </LocaleRoot>
  </StrictMode>,
);
