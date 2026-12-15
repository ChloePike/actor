import { ErrorView } from "../components/States.tsx";
import { useRouteError } from "react-router";

export function RouteError() {
  const err = useRouteError();
  return <ErrorView error={err} onRetry={() => location.reload()} />;
}
