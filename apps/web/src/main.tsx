import "@app/ui/styles.css";
import "./components/components.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";
import { LocaleRoot } from "./app/LocaleSwitch.tsx";
import { router } from "./app/routes.tsx";
import { captureInvite } from "./lib/invite.ts";
import { queryClient } from "./lib/query.ts";
import { SessionProvider } from "./lib/session.tsx";

// Crawler text injected by the edge Worker is not needed once the app runs.
document.getElementById("seo")?.remove();
captureInvite();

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
