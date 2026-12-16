import type { AdminAuthConfig, AdminSignInResponse, AdminTokenResponse, AdminTwoFactorChallenge } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { GoogleButton } from "../components/GoogleButton.tsx";
import { ErrorLine, PanelSkeleton } from "../components/States.tsx";
import { TwoFactorStep } from "../components/TwoFactor.tsx";
import { adminApi, setSession } from "../lib/api.ts";
import { LanguageSwitch } from "../lib/locale.tsx";
import { useSession } from "../lib/session.tsx";
import { useTurnstile } from "../lib/turnstile.ts";
import { Button, TextField } from "../ui/index.ts";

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

/** Finishes the first step: a session, or the second-factor step on the sign-in page */
export function afterFirstStep(res: AdminSignInResponse, navigate: (to: string) => void, show: (c: AdminTwoFactorChallenge["twoFactor"]) => void) {
  if ("twoFactor" in res) show(res.twoFactor);
  else finishSignIn(res, navigate);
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
  const [second, setSecond] = useState<AdminTwoFactorChallenge["twoFactor"] | null>(null);
  const start = useMutation({ mutationFn: () => adminApi("/auth/email/start", { method: "POST", body: { email, turnstileToken: turnstile.token } }), onSettled: turnstile.consume, onSuccess: () => setSent(true) });
  const verify = useMutation({ mutationFn: () => adminApi<AdminSignInResponse>("/auth/email/verify", { method: "POST", body: { email, code } }), onSuccess: (r) => afterFirstStep(r, navigate, setSecond) });
  if (!ready) return <PanelSkeleton />;
  if (account) return <Navigate to={safeNext()} replace />;
  if (second) {
    return (
      <div className="center-page">
        <div className="adm-login">
          <TwoFactorStep challenge={second} onDone={(r) => finishSignIn(r, navigate)} />
          <Button variant="secondary" block icon="chevron-left" onClick={() => { setSecond(null); setSent(false); setCode(""); }}>{t("admin.2fa.restart")}</Button>
        </div>
      </div>
    );
  }
  const google = (idToken: string, nonce: string) => adminApi<AdminSignInResponse>("/auth/google", { method: "POST", body: { idToken, nonce } }).then((r) => afterFirstStep(r, navigate, setSecond));
  return (
    <div className="center-page">
      <div className="adm-login">
        <h1 className="adm-login__title">{t("admin.login.title")}</h1>
        <p className="muted">{t("admin.login.hint")}</p>
        <GoogleButton clientId={cfg.data?.googleClientId} onCredential={google} />
        <div className="adm-login__or">{t("login.or")}</div>
        {!sent ? (
          <>
            <TextField label={t("login.email")} type="email" inputMode="email" autoComplete="email" placeholder={t("login.emailPlaceholder")} value={email} onChange={setEmail} />
            <div ref={turnstile.ref} />
            <Button block icon="mail" loading={start.isPending} disabled={!email || !turnstile.ready} onClick={() => start.mutate()}>{t("login.sendCode")}</Button>
          </>
        ) : (
          <>
            <TextField label={t("login.code")} hint={email} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))} />
            <Button block loading={verify.isPending} disabled={code.length !== 6} onClick={() => verify.mutate()}>{t("login.verify")}</Button>
          </>
        )}
        <ErrorLine error={start.error ?? verify.error ?? cfg.error} overrides={{ forbidden: "admin.login.forbidden" }} />
        <LanguageSwitch />
      </div>
    </div>
  );
}
