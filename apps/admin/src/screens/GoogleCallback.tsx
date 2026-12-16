import type { AdminSignInResponse } from "@app/contracts";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useT } from "@app/i18n/react";
import { ErrorLine, PanelSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { afterFirstStep } from "./Login.tsx";

export default function GoogleCallback() {
  const t = useT();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  // The code is single-use: never exchange it twice (StrictMode runs effects twice in development)
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const p = new URLSearchParams(location.search);
    const expected = sessionStorage.getItem("oauth_state");
    sessionStorage.removeItem("oauth_state");
    const code = p.get("code");
    if (!code || !expected || p.get("state") !== expected) return void navigate("/login", { replace: true });
    void adminApi<AdminSignInResponse>("/auth/google", { method: "POST", body: { code, redirectUri: `${location.origin}/auth/google` } })
      .then((r) => afterFirstStep(r, (to) => navigate(to, { replace: true })))
      .catch(setError);
  }, [navigate]);
  if (!error) return <PanelSkeleton />;
  return (
    <div className="center-page">
      <div className="stack" style={{ maxWidth: 360 }}>
        <ErrorLine error={error} overrides={{ forbidden: "admin.login.forbidden" }} />
        <Link to="/login" replace className="adm-strong">{t("login.title")}</Link>
      </div>
    </div>
  );
}
