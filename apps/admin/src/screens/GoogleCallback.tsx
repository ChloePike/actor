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
  // Read the redirect once (StrictMode runs effects twice in development)
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const p = new URLSearchParams(location.hash.slice(1));
    const expected = sessionStorage.getItem("oauth_state");
    const nonce = sessionStorage.getItem("oauth_nonce");
    sessionStorage.removeItem("oauth_state");
    sessionStorage.removeItem("oauth_nonce");
    history.replaceState(null, "", location.pathname);
    const idToken = p.get("id_token");
    if (!idToken || !nonce || !expected || p.get("state") !== expected) return void navigate("/login", { replace: true });
    void adminApi<AdminSignInResponse>("/auth/google", { method: "POST", body: { idToken, nonce } })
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
