import type { PublicConfig, TokenResponse } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Icon } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { CodeBoxes, StepScreen } from "../components/Onboard.tsx";
import { deviceTimeZone } from "../lib/timezone.ts";
import { api, ApiError, setAccessToken } from "../lib/api.ts";
import { startGoogle } from "../lib/google.ts";
import { useApi } from "../lib/hooks.ts";
import { queryClient } from "../lib/query.ts";
import { LegalLinks } from "../components/Legal.tsx";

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

/** Seconds the server waits before it sends another code (OTP_RESEND_MS in domain/auth). */
const RESEND_SECONDS = 60;
/** Tile heights of the decorative wall behind the brand (board Login), per column. */
const WALL = [
  { offset: -30, tiles: [170, 230, 150, 220, 200] },
  { offset: -90, tiles: [220, 160, 240, 180, 200] },
  { offset: -10, tiles: [200, 180, 230, 160, 220] },
];

function GoogleMark() {
  return (
    <svg className="lg__glogo" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function EmailInput({ value, onChange, autoFocus, onFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean; onFocus?: () => void }) {
  const t = useT();
  return (
    <label className="lg-email">
      <span><Icon name="message" size={18} /></span>
      <input type="email" inputMode="email" autoComplete="email" aria-label={t("login.email")} placeholder={t("login.emailPlaceholder")} autoFocus={autoFocus} onFocus={onFocus} value={value} onChange={(e) => onChange(e.target.value.trim())} />
    </label>
  );
}

export default function Login() {
  const t = useT();
  const navigate = useNavigate();
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const turnstile = useTurnstile(cfg.data?.turnstileSiteKey);
  const [stage, setStage] = useState<"start" | "email" | "code">("start");
  const [email, setEmail] = useState("");
  const [emailOnly, setEmailOnly] = useState(false);
  const [code, setCode] = useState("");
  const [wait, setWait] = useState(0);
  const start = useMutation({
    mutationFn: () => api("/auth/email/start", { method: "POST", body: { email, turnstileToken: turnstile.token } }),
    onSuccess: () => {
      setStage("code");
      setCode("");
      setWait(RESEND_SECONDS);
    },
  });
  const verify = useMutation({ mutationFn: (c: string) => api<TokenResponse>("/auth/email/verify", { method: "POST", body: { email, code: c, timeZone: deviceTimeZone() } }), onSuccess: (r) => finishSignIn(r, navigate) });
  useEffect(() => {
    if (wait <= 0) return;
    const id = window.setTimeout(() => setWait((w) => w - 1), 1000);
    return () => window.clearTimeout(id);
  }, [wait]);
  const google = () => {
    if (!cfg.data) return;
    const next = new URLSearchParams(location.search).get("next");
    if (next) sessionStorage.setItem("login_next", next);
    startGoogle(cfg.data.googleClientId, "signin");
  };
  const canSend = /^\S+@\S+\.\S+$/.test(email) && !!turnstile.token && !start.isPending;
  const send = (e?: FormEvent) => {
    e?.preventDefault();
    if (canSend) start.mutate();
  };
  const onCode = (v: string) => {
    setCode(v);
    verify.reset();
    if (v.length === 6) verify.mutate(v);
  };
  const err = (stage === "code" ? verify.error ?? start.error : start.error) as ApiError | null;
  const errorLine = err ? <div role="alert" className="onb__error">{t(err.messageKey)}</div> : null;
  const captcha = <div ref={turnstile.ref} />;

  if (stage === "code") {
    return (
      <StepScreen onBack={() => setStage("start")} title={t("login.codeTitle")} text={t("login.codeSent", { email })}>
        <CodeBoxes label={t("login.codeLabel")} value={code} onChange={onCode} disabled={verify.isPending} />
        {errorLine}
        <div className="onb-resend">
          {wait > 0 ? t("login.resendIn", { n: wait }) : <button type="button" disabled={start.isPending} onClick={() => start.mutate()}>{t("login.resend")}</button>}
        </div>
        {captcha}
      </StepScreen>
    );
  }
  if (stage === "email") {
    return (
      <form onSubmit={send}>
        <StepScreen onBack={() => setStage("start")} title={t("login.emailTitle")} text={t("login.emailText")} footer={<Button type="submit" block disabled={!canSend}>{t("login.sendCode")}</Button>}>
          <div style={{ padding: "12px 16px 0" }}><EmailInput value={email} onChange={setEmail} autoFocus /></div>
          {errorLine}
          <div style={{ padding: "12px 16px" }}>{captcha}</div>
        </StepScreen>
      </form>
    );
  }
  return (
    <div className="lg">
      <div className="lg__row">
        <div className="lg__art">
          <div className="lg__tiles" aria-hidden="true">
            {WALL.map((c, i) => (
              <div key={i} className="lg__tilecol" style={{ marginTop: c.offset }}>
                {c.tiles.map((h, j) => <span key={j} className="lg__tile" style={{ height: h }} />)}
              </div>
            ))}
          </div>
          <div className="lg__brand">
            <span className="lg__logo" role="img" aria-label={t("login.logo")} />
            <h1 className="lg__name">{t("login.brand")}</h1>
            <div className="lg__tagline">{t("login.tagline")}</div>
          </div>
        </div>
        <div className="lg__form">
          <div className="lg__mobile">
            <button type="button" className="lg__btn lg__btn--primary" onClick={google}><GoogleMark />{t("login.google")}</button>
            <button type="button" className="lg__btn" onClick={() => setStage("email")}>{t("login.withEmail")}</button>
            <div className="lg__fine">{t("login.fine")}</div>
            <footer className="lg__legal"><LegalLinks /></footer>
          </div>
          <form className="lg__desktop" onSubmit={send}>
            <div className="lg__panel">
              <h2 className="lg__title">{t("login.heading")}</h2>
              <div className="lg__lead">{t("login.lead")}</div>
              {emailOnly ? null : (
                <>
                  <button type="button" className="lg__btn lg__btn--primary" onClick={google}><GoogleMark />{t("login.google")}</button>
                  <div className="lg__or">{t("login.or")}</div>
                </>
              )}
              <div>
                <EmailInput value={email} onChange={setEmail} onFocus={() => setEmailOnly(true)} />
                {captcha}
              </div>
              <button type="submit" className="lg__btn" disabled={!canSend}>{t("login.sendCode")}</button>
              {err ? <div role="alert" style={{ color: "var(--unread)", fontSize: 14, lineHeight: "20px" }}>{t(err.messageKey)}</div> : null}
              {emailOnly ? <button type="button" className="lg__btn" onClick={() => setEmailOnly(false)}>{t("login.allOptions")}</button> : null}
              <div className="lg__fine">{t("login.fine")}</div>
              <footer className="lg__legal"><LegalLinks /></footer>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
