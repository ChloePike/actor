import { useEffect } from "react";
import { useRouteError } from "react-router";
import { ErrorView } from "../components/States.tsx";

/** A chunk of an earlier deploy that is gone (the open tab predates the deploy) */
const STALE_CHUNK = /dynamically imported module|Importing a module script failed|module script|Failed to fetch/i;

export function RouteError() {
  const err = useRouteError();
  const stale = err instanceof Error && STALE_CHUNK.test(err.message);
  // Reload onto the current deploy instead of showing an error; once a minute at most, so a real outage still shows
  const reload = stale && Date.now() - Number(sessionStorage.getItem("staleReload")) > 60_000;
  useEffect(() => {
    if (!reload) return;
    sessionStorage.setItem("staleReload", String(Date.now()));
    location.reload();
  }, [reload]);
  if (reload) return null;
  return <ErrorView error={err} onRetry={() => location.reload()} />;
}
