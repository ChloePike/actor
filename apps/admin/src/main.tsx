import "@app/ui/styles.css";
import "./components/admin.css";
import { resolveLocale } from "@app/i18n";
import { I18nProvider } from "@app/i18n/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";
import { router } from "./app/routes.tsx";
import { queryClient } from "./lib/query.ts";
import { SessionProvider } from "./lib/session.tsx";

const locale = resolveLocale(navigator.language);
document.documentElement.lang = locale;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider locale={locale}>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <RouterProvider router={router} />
        </SessionProvider>
      </QueryClientProvider>
    </I18nProvider>
  </StrictMode>,
);
