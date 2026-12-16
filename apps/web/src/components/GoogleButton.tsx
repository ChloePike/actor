import { useLocale, useT } from "@app/i18n/react";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "../lib/api.ts";
import { isDark, loadGoogle, newNonce } from "../lib/google.ts";

/** Google's own button (Identity Services, popup, no redirect). `onCredential` gets the ID token and its nonce; a thrown ApiError shows under the button. */
export function GoogleButton({ clientId, onCredential }: { clientId: string | undefined; onCredential: (idToken: string, nonce: string) => Promise<unknown> }) {
  const t = useT();
  const locale = useLocale();
  const box = useRef<HTMLDivElement>(null);
  const handler = useRef(onCredential);
  handler.current = onCredential;
  const [error, setError] = useState<ApiError | null>(null);
  const [ready, setReady] = useState(false);
  const [dark, setDark] = useState(isDark);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const sync = () => setDark(isDark());
    const mq = matchMedia("(prefers-color-scheme: light)");
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    mq.addEventListener("change", sync);
    const ro = new ResizeObserver(() => setWidth(Math.round(el.clientWidth)));
    ro.observe(el);
    return () => {
      mo.disconnect();
      mq.removeEventListener("change", sync);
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
      window.google.accounts.id.renderButton(el, { theme: dark ? "filled_black" : "outline", size: "large", shape: "pill", text: "continue_with", width: Math.min(400, Math.max(200, width)), locale });
      setReady(true);
    }).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [clientId, locale, dark, width]);
  return (
    <>
      <div ref={box} className={ready ? "lg__google" : "lg__google lg__google--wait"} />
      {error ? <div role="alert" className="onb__error">{t(error.messageKey)}</div> : null}
    </>
  );
}
