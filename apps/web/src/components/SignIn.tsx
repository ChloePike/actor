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
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: { sitekey: string; appearance: "interaction-only"; callback: (token: string) => void; "expired-callback": () => void; "error-callback": () => void }) => string;
      reset: (id: string) => void;
      remove: (id: string) => void;
    };
  }
}

export function useTurnstile(siteKey: string | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const [token, setToken] = useState("");
  const widget = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!siteKey || !ref.current) return;
    const el = ref.current;
    // Invisible unless Cloudflare wants an interaction (managed mode), like reCAPTCHA v3 falling back to v2
    const render = () => {
      if (!window.turnstile || widget.current !== undefined) return;
      widget.current = window.turnstile.render(el, { sitekey: siteKey, appearance: "interaction-only", callback: setToken, "expired-callback": () => setToken(""), "error-callback": () => setToken("") });
    };
    if (window.turnstile) render();
    else {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
      s.async = true;
      s.onload = render;
      document.head.appendChild(s);
    }
    return () => {
      if (widget.current !== undefined) window.turnstile?.remove(widget.current);
      widget.current = undefined;
    };
  }, [siteKey]);
  // A token passes siteverify once: after each send the widget gets a new one
  const consume = () => {
    setToken("");
    if (widget.current !== undefined) window.turnstile?.reset(widget.current);
  };
  // An empty site key (config loaded) turns the check off; undefined means the config is still loading
  return { ref, token, ready: siteKey === "" || !!token, consume };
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
      <input type="email" inputMode="email" autoComplete="email" aria-label={t("login.emailPlaceholder")} placeholder={t("login.emailPlaceholder")} value={value} onChange={(e) => onChange(e.target.value.trim())} />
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
    onSettled: turnstile.consume,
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
  // Next works before the invisible check has its token: the send waits for it
  const [queued, setQueued] = useState(false);
  const canSend = /^\S+@\S+\.\S+$/.test(email) && !start.isPending && !queued;
  const send = (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSend) return;
    if (turnstile.ready) start.mutate();
    else setQueued(true);
  };
  useEffect(() => {
    if (!queued || !turnstile.ready) return;
    setQueued(false);
    start.mutate();
  }, [queued, turnstile.ready]);
  const onCode = (v: string) => {
    setCode(v);
    verify.reset();
    if (v.length === 6) verify.mutate(v);
  };
  const err = (stage === "code" ? verify.error ?? start.error : start.error) as ApiError | null;
  return { clientId: cfg.data?.googleClientId, stage, setStage, email, setEmail, code, wait, start, verify, google, canSend, sending: queued || start.isPending, send, onCode, err, captcha: cfg.data?.turnstileSiteKey ? <div ref={turnstile.ref} /> : null };
}

/** The sign-in column of the dialog and the /login page: Google, "or", email, Next; then the code step. */
export function SignInForm() {
  const t = useT();
  const s = useSignIn(true);
  const alert = s.err ? <div role="alert" className="onb__error">{t(s.err.messageKey)}</div> : null;
  // The Turnstile slot stays mounted across both steps (it sits after them), so a resend gets a fresh token
  const step =
    s.stage === "code" ? (
      <div className="signin__body">
        <h2 className="lg__title">{t("login.codeTitle")}</h2>
        <div className="lg__lead">{t("login.codeSent", { email: s.email })}</div>
        <CodeBoxes label={t("login.codeLabel")} value={s.code} onChange={s.onCode} disabled={s.verify.isPending} />
        {alert}
        <div className="lg__links">
          {s.wait > 0 ? t("login.resendIn", { n: s.wait }) : <button type="button" disabled={!s.canSend} onClick={() => s.send()}>{t("login.resend")}</button>}
          <button type="button" onClick={() => s.setStage("email")}>{t("common.back")}</button>
        </div>
      </div>
    ) : (
      <form className="signin__body" onSubmit={s.send}>
        <GoogleButton clientId={s.clientId} onCredential={s.google} />
        <div className="lg__or">{t("login.or")}</div>
        <EmailField value={s.email} onChange={s.setEmail} />
        <button type="submit" className="lg__btn lg__btn--primary" disabled={!s.canSend} aria-busy={s.sending}>{t("login.next")}</button>
        {alert}
        <div className="lg__fine">{t("login.fine")}</div>
      </form>
    );
  return (
    <>
      {step}
      <div className="signin__captcha">{s.captcha}</div>
    </>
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
