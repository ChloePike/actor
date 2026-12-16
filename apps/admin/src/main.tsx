import "@app/ui/tokens.css";
import "./ui/ui.css";
import "./components/admin.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";
import { router } from "./app/routes.tsx";
import { LocaleProvider } from "./lib/locale.tsx";
import { queryClient } from "./lib/query.ts";
import { SessionProvider } from "./lib/session.tsx";
import { ToastProvider } from "./ui/index.ts";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LocaleProvider>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </SessionProvider>
      </QueryClientProvider>
    </LocaleProvider>
  </StrictMode>,
);
