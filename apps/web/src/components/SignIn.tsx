import type { PublicConfig, TokenResponse } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Icon, IconButton, Sheet } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, onOpenSignIn, setAccessToken } from "../lib/api.ts";
import { startGoogle } from "../lib/google.ts";
import { useApi } from "../lib/hooks.ts";
import { queryClient } from "../lib/query.ts";
import { useSession } from "../lib/session.tsx";
import { deviceTimeZone } from "../lib/timezone.ts";
import { CodeBoxes } from "./Onboard.tsx";

declare global {
  interface Window { turnstile?: { render: (el: HTMLElement, opts: { sitekey: string; callback: (token: string) => void }) => void } }
}

export function useTurnstile(siteKey: string | undefined) {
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
  // An empty site key (config loaded) turns the check off; undefined means the config is still loading
  return { ref, token, ready: siteKey === "" || !!token };
}

/** Only same-origin relative paths are accepted as a post-login destination. */
function safeNext(): string {
  const next = new URLSearchParams(location.search).get("next") ?? sessionStorage.getItem("login_next") ?? "/";
  sessionStorage.removeItem("login_next");
  return next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

/** `stay`: signed in from the dialog, so a finished sign-in leaves the page where it is. */
export function finishSignIn(res: TokenResponse, navigate: (to: string) => void, stay = false) {
  setAccessToken(res.accessToken);
  void queryClient.invalidateQueries({ queryKey: ["me"] });
  if (res.account.needsSignup) navigate("/signup");
  else if (!stay) navigate(safeNext());
}

/** Seconds the server waits before it sends another code (OTP_RESEND_MS in domain/auth). */
const RESEND_SECONDS = 60;
export function GoogleMark() {
  return (
    <svg className="lg__glogo" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

export function EmailInput({ value, onChange, autoFocus, onFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean; onFocus?: () => void }) {
  const t = useT();
  return (
    <label className="lg-email">
      <span><Icon name="message" size={18} /></span>
      <input type="email" inputMode="email" autoComplete="email" aria-label={t("login.email")} placeholder={t("login.emailPlaceholder")} autoFocus={autoFocus} onFocus={onFocus} value={value} onChange={(e) => onChange(e.target.value.trim())} />
    </label>
  );
}


/** State and calls of the sign-in flow, shared by the /login page and the dialog. */
export function useSignIn(stay = false) {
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
  const verify = useMutation({ mutationFn: (c: string) => api<TokenResponse>("/auth/email/verify", { method: "POST", body: { email, code: c, timeZone: deviceTimeZone() } }), onSuccess: (r) => finishSignIn(r, navigate, stay) });
  useEffect(() => {
    if (wait <= 0) return;
    const id = window.setTimeout(() => setWait((w) => w - 1), 1000);
    return () => window.clearTimeout(id);
  }, [wait]);
  const google = () => {
    if (!cfg.data) return;
    const next = stay ? location.pathname + location.search : new URLSearchParams(location.search).get("next");
    if (next) sessionStorage.setItem("login_next", next);
    startGoogle(cfg.data.googleClientId, "signin");
  };
  const canSend = /^\S+@\S+\.\S+$/.test(email) && turnstile.ready && !start.isPending;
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
  return { stage, setStage, email, setEmail, emailOnly, setEmailOnly, code, wait, start, verify, google, canSend, send, onCode, err, captcha: <div ref={turnstile.ref} /> };
}

/** The dialog body: Google, the divider, email, then the code (boards Login, LoginMobile in one column). */
function SignInPanel() {
  const t = useT();
  const s = useSignIn(true);
  const alert = s.err ? <div role="alert" className="onb__error">{t(s.err.messageKey)}</div> : null;
  if (s.stage === "code")
    return (
      <div className="signin__body">
        <h2 className="lg__title">{t("login.codeTitle")}</h2>
        <div className="lg__lead">{t("login.codeSent", { email: s.email })}</div>
        <CodeBoxes label={t("login.codeLabel")} value={s.code} onChange={s.onCode} disabled={s.verify.isPending} />
        {alert}
        <div className="onb-resend">
          {s.wait > 0 ? t("login.resendIn", { n: s.wait }) : <button type="button" disabled={s.start.isPending} onClick={() => s.start.mutate()}>{t("login.resend")}</button>}
        </div>
        {s.captcha}
      </div>
    );
  return (
    <form className="signin__body" onSubmit={s.send}>
      <h2 className="lg__title">{t("login.heading")}</h2>
      <div className="lg__lead">{t("login.lead")}</div>
      {s.emailOnly ? null : (
        <>
          <button type="button" className="lg__btn lg__btn--primary" onClick={s.google}><GoogleMark />{t("login.google")}</button>
          <div className="lg__or">{t("login.or")}</div>
        </>
      )}
      <div>
        <EmailInput value={s.email} onChange={s.setEmail} onFocus={() => s.setEmailOnly(true)} />
        {s.captcha}
      </div>
      <button type="submit" className="lg__btn" disabled={!s.canSend}>{t("login.sendCode")}</button>
      {alert}
      {s.emailOnly ? <button type="button" className="lg__btn" onClick={() => s.setEmailOnly(false)}>{t("login.allOptions")}</button> : null}
      <div className="lg__fine">{t("login.fine")}</div>
    </form>
  );
}

/** Sign-in over the current page (opened by `openSignIn`); closes itself once the session exists. */
export function SignInDialog() {
  const t = useT();
  const { signedIn } = useSession();
  const [open, setOpen] = useState(false);
  useEffect(() => onOpenSignIn(() => setOpen(true)), []);
  useEffect(() => {
    if (signedIn) setOpen(false);
  }, [signedIn]);
  if (!open) return null;
  return (
    <Sheet label={t("login.title")} onClose={() => setOpen(false)}>
      <div className="signin">
        <IconButton variant="plain" icon="close" label={t("common.close")} onClick={() => setOpen(false)} />
        <SignInPanel />
      </div>
    </Sheet>
  );
}
