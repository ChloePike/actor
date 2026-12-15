import { Navigate, Outlet, useLocation } from "react-router";
import { ListSkeleton } from "../components/States.tsx";
import { useSession } from "../lib/session.tsx";

/**
 * Signed-in, fully registered users only. Pending accounts are sent to finish sign-up; a suspended account keeps only
 * its standing and appeals.
 */
export function RequireAuth() {
  const { ready, signedIn, me } = useSession();
  const loc = useLocation();
  if (!ready) return <ListSkeleton rows={4} />;
  if (!signedIn) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (me?.status === "pending") return <Navigate to="/signup" replace />;
  if (me?.status === "suspended" && !loc.pathname.startsWith("/settings/standing")) return <Navigate to="/settings/standing" replace />;
  return <Outlet />;
}
