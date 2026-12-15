import { Navigate, Outlet, useLocation } from "react-router";
import { sectionsFor } from "../components/Shell.tsx";
import { PanelSkeleton } from "../components/States.tsx";
import { useSession } from "../lib/session.tsx";

/** Signed-in staff only; a section outside the role's set falls back to the first allowed one. */
export function RequireStaff() {
  const { ready, account } = useSession();
  const loc = useLocation();
  if (!ready) return <PanelSkeleton />;
  if (!account) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  const allowed = sectionsFor(account.role);
  const section = loc.pathname.split("/")[1] ?? "";
  if (!allowed.includes(section as (typeof allowed)[number])) return <Navigate to={`/${allowed[0]}`} replace />;
  return <Outlet />;
}
