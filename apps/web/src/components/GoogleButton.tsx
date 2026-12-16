import { useLocale, useT } from "@app/i18n/react";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "../lib/api.ts";
import { loadGoogle, newNonce } from "../lib/google.ts";

/**
 * Our pill button with Google's own (Identity Services, popup, no redirect) laid over it invisibly: the iframe takes
 * the click, so the look is ours and the flow stays GIS. `onCredential` gets the ID token and its nonce; a thrown ApiError shows under the button. */
export function GoogleButton({ clientId, onCredential }: { clientId: string | undefined; onCredential: (idToken: string, nonce: string) => Promise<unknown> }) {
  const t = useT();
  const locale = useLocale();
  const box = useRef<HTMLDivElement>(null);
  const handler = useRef(onCredential);
  handler.current = onCredential;
  const [error, setError] = useState<ApiError | null>(null);
  const [ready, setReady] = useState(false);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.round(el.clientWidth)));
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);
  useEffect(() => {
    const el = box.current;
    if (!clientId || !el || !width) return;
    let live = true;
    void loadGoogle().then(() => {
      if (!live || !window.google) return;
      const nonce = newNonce();
      window.google.accounts.id.initialize({
        client_id: clientId,
        nonce,
        ux_mode: "popup",
        callback: ({ credential }) => {
          setError(null);
          handler.current(credential, nonce).catch((e: unknown) => setError(e instanceof ApiError ? e : new ApiError(0, "internal", "internal")));
        },
      });
      el.replaceChildren();
      window.google.accounts.id.renderButton(el, { theme: "outline", size: "large", shape: "pill", text: "continue_with", width: Math.min(400, Math.max(200, width)), locale });
      setReady(true);
    }).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [clientId, locale, width]);
  return (
    <>
      <div className="lg__google">
        <span className="lg__btn lg__btn--primary" aria-hidden="true"><GoogleMark />{t("login.google")}</span>
        <div ref={box} className="lg__google-gis" hidden={!ready} />
      </div>
      {error ? <div role="alert" className="onb__error">{t(error.messageKey)}</div> : null}
    </>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.9 6.1C12.4 13.7 17.7 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z" />
      <path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C.9 16.6 0 20.2 0 24s.9 7.4 2.6 10.7l7.9-6.1z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.7 2.2-8.5 2.2-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z" />
    </svg>
  );
}
