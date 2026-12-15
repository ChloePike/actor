import type { AdminAuthConfig, AdminTokenResponse } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, TextField } from "@app/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { ErrorLine, PanelSkeleton } from "../components/States.tsx";
import { adminApi, setSession } from "../lib/api.ts";
import { useSession } from "../lib/session.tsx";
import { useTurnstile } from "../lib/turnstile.ts";

/** Only same-origin relative paths are accepted as a post-login destination. */
function safeNext(): string {
  const next = new URLSearchParams(location.search).get("next") ?? sessionStorage.getItem("login_next") ?? "/";
  sessionStorage.removeItem("login_next");
  return next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export function finishSignIn(res: AdminTokenResponse, navigate: (to: string) => void) {
  setSession(res);
  navigate(safeNext());
}

export default function Login() {
  const t = useT();
  const navigate = useNavigate();
  const { ready, account } = useSession();
  const cfg = useQuery({ queryKey: ["auth-config"], queryFn: () => adminApi<AdminAuthConfig>("/auth/config"), staleTime: Infinity });
  const turnstile = useTurnstile(cfg.data?.turnstileSiteKey);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const start = useMutation({ mutationFn: () => adminApi("/auth/email/start", { method: "POST", body: { email, turnstileToken: turnstile.token } }), onSuccess: () => setSent(true) });
  const verify = useMutation({ mutationFn: () => adminApi<AdminTokenResponse>("/auth/email/verify", { method: "POST", body: { email, code } }), onSuccess: (r) => finishSignIn(r, navigate) });
  if (!ready) return <PanelSkeleton />;
  if (account) return <Navigate to={safeNext()} replace />;
  const google = () => {
    if (!cfg.data) return;
    const state = crypto.randomUUID();
    sessionStorage.setItem("oauth_state", state);
    const next = new URLSearchParams(location.search).get("next");
    if (next) sessionStorage.setItem("login_next", next);
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.search = new URLSearchParams({ client_id: cfg.data.googleClientId, redirect_uri: `${location.origin}/auth/google`, response_type: "code", scope: "openid email", state, prompt: "select_account" }).toString();
    location.assign(u.toString());
  };
  return (
    <div className="center-page">
      <div className="stack" style={{ width: "100%", maxWidth: 360, gap: 16 }}>
        <h1 style={{ margin: 0, fontSize: 26 }}>{t("admin.login.title")}</h1>
        <p className="muted" style={{ margin: 0 }}>{t("admin.login.hint")}</p>
        <Button variant="secondary" block disabled={!cfg.data} onClick={google}>{t("login.google")}</Button>
        <div className="muted" style={{ textAlign: "center" }}>{t("login.or")}</div>
        {!sent ? (
          <>
            <TextField label={t("login.email")} type="email" inputMode="email" autoComplete="email" placeholder={t("login.emailPlaceholder")} value={email} onChange={setEmail} />
            <div ref={turnstile.ref} />
            <Button block disabled={!email || !turnstile.token || start.isPending} onClick={() => start.mutate()}>{t("login.sendCode")}</Button>
          </>
        ) : (
          <>
            <TextField label={t("login.code")} hint={email} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))} />
            <Button block disabled={code.length !== 6 || verify.isPending} onClick={() => verify.mutate()}>{t("login.verify")}</Button>
          </>
        )}
        <ErrorLine error={start.error ?? verify.error ?? cfg.error} overrides={{ forbidden: "admin.login.forbidden" }} />
      </div>
    </div>
  );
}
