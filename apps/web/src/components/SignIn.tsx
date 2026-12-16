import type { PublicConfig, TokenResponse } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Icon, IconButton, Sheet } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, onOpenSignIn, setAccessToken } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { queryClient } from "../lib/query.ts";
import { useSession } from "../lib/session.tsx";
import { deviceTimeZone } from "../lib/timezone.ts";
import { CodeBoxes } from "./Onboard.tsx";
import { GoogleButton } from "./GoogleButton.tsx";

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
export function EmailField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useT();
  return (
    <label className="lg-field">
      <input type="email" inputMode="email" autoComplete="email" placeholder=" " value={value} onChange={(e) => onChange(e.target.value.trim())} />
      <span>{t("login.emailPlaceholder")}</span>
    </label>
  );
}

/** State and calls of the sign-in flow, shared by the /login page and the dialog. */
export function useSignIn(stay = false) {
  const navigate = useNavigate();
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const turnstile = useTurnstile(cfg.data?.turnstileSiteKey);
  const [stage, setStage] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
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
  const google = (idToken: string, nonce: string) =>
    api<TokenResponse>("/auth/google", { method: "POST", body: { idToken, nonce, timeZone: deviceTimeZone() } }).then((r) => finishSignIn(r, navigate, stay));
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
  return { clientId: cfg.data?.googleClientId, stage, setStage, email, setEmail, code, wait, start, verify, google, canSend, send, onCode, err, captcha: cfg.data?.turnstileSiteKey ? <div ref={turnstile.ref} /> : null };
}

/** The sign-in column of the dialog and the /login page: Google, "or", email, Next; then the code step. */
export function SignInForm() {
  const t = useT();
  const s = useSignIn(true);
  const alert = s.err ? <div role="alert" className="onb__error">{t(s.err.messageKey)}</div> : null;
  const mark = <span className="lg__logo" role="img" aria-label={t("login.logo")} />;
  if (s.stage === "code")
    return (
      <div className="signin__body">
        {mark}
        <h2 className="lg__title">{t("login.codeTitle")}</h2>
        <div className="lg__lead">{t("login.codeSent", { email: s.email })}</div>
        <CodeBoxes label={t("login.codeLabel")} value={s.code} onChange={s.onCode} disabled={s.verify.isPending} />
        {alert}
        <div className="lg__links">
          {s.wait > 0 ? t("login.resendIn", { n: s.wait }) : <button type="button" disabled={s.start.isPending} onClick={() => s.start.mutate()}>{t("login.resend")}</button>}
          <button type="button" onClick={() => s.setStage("email")}>{t("common.back")}</button>
        </div>
        {s.captcha}
      </div>
    );
  return (
    <form className="signin__body" onSubmit={s.send}>
      {mark}
      <h2 className="lg__title">{t("login.title")}</h2>
      <GoogleButton clientId={s.clientId} onCredential={s.google} />
      <div className="lg__or">{t("login.or")}</div>
      <EmailField value={s.email} onChange={s.setEmail} />
      {s.captcha}
      <button type="submit" className="lg__btn lg__btn--primary" disabled={!s.canSend}>{t("login.next")}</button>
      {alert}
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
        <SignInForm />
      </div>
    </Sheet>
  );
}
