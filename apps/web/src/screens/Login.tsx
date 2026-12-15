import { useT } from "@app/i18n/react";
import { Button, TextField } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, setAccessToken } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { queryClient } from "../lib/query.ts";

interface PublicConfig { googleClientId: string; turnstileSiteKey: string }
interface TokenResponse { accessToken: string; account: { needsSignup: boolean } }

declare global {
  interface Window { turnstile?: { render: (el: HTMLElement, opts: { sitekey: string; callback: (token: string) => void }) => void } }
}

function useTurnstile(siteKey: string | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const [token, setToken] = useState("");
  useEffect(() => {
    if (!siteKey || !ref.current) return;
    const el = ref.current;
    const render = () => window.turnstile?.render(el, { sitekey: siteKey, callback: setToken });
    if (window.turnstile) return render();
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
    s.async = true;
    s.onload = render;
    document.head.appendChild(s);
  }, [siteKey]);
  return { ref, token };
}

/** Only same-origin relative paths are accepted as a post-login destination. */
function safeNext(): string {
  const next = new URLSearchParams(location.search).get("next") ?? sessionStorage.getItem("login_next") ?? "/";
  sessionStorage.removeItem("login_next");
  return next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export function finishSignIn(res: TokenResponse, navigate: (to: string) => void) {
  setAccessToken(res.accessToken);
  void queryClient.invalidateQueries({ queryKey: ["me"] });
  navigate(res.account.needsSignup ? "/signup" : safeNext());
}

export default function Login() {
  const t = useT();
  const navigate = useNavigate();
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const turnstile = useTurnstile(cfg.data?.turnstileSiteKey);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const start = useMutation({ mutationFn: () => api("/auth/email/start", { method: "POST", body: { email, turnstileToken: turnstile.token } }), onSuccess: () => setSent(true) });
  const verify = useMutation({ mutationFn: () => api<TokenResponse>("/auth/email/verify", { method: "POST", body: { email, code } }), onSuccess: (r) => finishSignIn(r, navigate) });
  const google = () => {
    if (!cfg.data) return;
    const state = crypto.randomUUID();
    sessionStorage.setItem("oauth_state", state);
    const next = new URLSearchParams(location.search).get("next");
    if (next) sessionStorage.setItem("login_next", next);
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.search = new URLSearchParams({ client_id: cfg.data.googleClientId, redirect_uri: `${location.origin}/auth/google`, response_type: "code", scope: "openid email profile", state, prompt: "select_account" }).toString();
    location.assign(u.toString());
  };
  const err = (start.error ?? verify.error) as ApiError | null;
  return (
    <div className="center-page">
      <div className="stack" style={{ width: "100%", maxWidth: 360, gap: 16 }}>
        <h1 style={{ margin: 0, fontSize: 28 }}>{t("login.title")}</h1>
        <Button variant="secondary" block onClick={google}>{t("login.google")}</Button>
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
        {err ? <div role="alert" style={{ color: "var(--unread)" }}>{t(err.messageKey)}</div> : null}
      </div>
    </div>
  );
}
