import { createBrowserRouter, useRouteError } from "react-router";
import { Shell } from "../components/Shell.tsx";
import { ErrorView } from "../components/States.tsx";
import { RequireStaff } from "./guards.tsx";

const screen = (load: () => Promise<{ default: React.ComponentType }>) => async () => ({ Component: (await load()).default });

function RouteError() {
  return <ErrorView error={useRouteError()} onRetry={() => location.reload()} />;
}

export const router = createBrowserRouter([
  { path: "/login", lazy: screen(() => import("../screens/Login.tsx")) },
  { path: "/auth/google", lazy: screen(() => import("../screens/GoogleCallback.tsx")) },
  {
    element: <RequireStaff />,
    errorElement: <RouteError />,
    children: [
      {
        element: <Shell />,
        children: [
          { path: "/dashboard", lazy: screen(() => import("../screens/Dashboard.tsx")) },
          { path: "/inbox", lazy: screen(() => import("../screens/Inbox.tsx")) },
          { path: "/accounts", lazy: screen(() => import("../screens/Accounts.tsx")) },
          { path: "/moderation/:tab?", lazy: screen(() => import("../screens/Moderation.tsx")) },
          { path: "/characters", lazy: screen(() => import("../screens/Characters.tsx")) },
          { path: "/content/sounds", lazy: screen(() => import("../screens/Sounds.tsx")) },
          { path: "/content/:tab?", lazy: screen(() => import("../screens/Content.tsx")) },
          { path: "/drama", lazy: screen(() => import("../screens/Drama.tsx")) },
          { path: "/links", lazy: screen(() => import("../screens/Links.tsx")) },
          { path: "/topics", lazy: screen(() => import("../screens/Topics.tsx")) },
          { path: "/orders", lazy: screen(() => import("../screens/Orders.tsx")) },
          { path: "/subscriptions", lazy: screen(() => import("../screens/Subscriptions.tsx")) },
          { path: "/plans", lazy: screen(() => import("../screens/Plans.tsx")) },
          { path: "/pricing/:tab?", lazy: screen(() => import("../screens/Pricing.tsx")) },
          { path: "/boosts", lazy: screen(() => import("../screens/Boosts.tsx")) },
          { path: "/tips", lazy: screen(() => import("../screens/Tips.tsx")) },
          { path: "/messages", lazy: screen(() => import("../screens/Tips.tsx")) },
          { path: "/payouts", lazy: screen(() => import("../screens/Payouts.tsx")) },
          { path: "/heat-pool", lazy: screen(() => import("../screens/HeatPool.tsx")) },
          { path: "/creators", lazy: screen(() => import("../screens/Creators.tsx")) },
          { path: "/oidc", lazy: screen(() => import("../screens/OidcClients.tsx")) },
          { path: "/costs", lazy: screen(() => import("../screens/Costs.tsx")) },
          { path: "/system/:tab?", lazy: screen(() => import("../screens/System.tsx")) },
          { path: "/config", lazy: screen(() => import("../screens/Config.tsx")) },
          { path: "/audit", lazy: screen(() => import("../screens/Audit.tsx")) },
          { path: "/security", lazy: screen(() => import("../screens/Security.tsx")) },
          { path: "*", element: null },
        ],
      },
    ],
  },
]);
