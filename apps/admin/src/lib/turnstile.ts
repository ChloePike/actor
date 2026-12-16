import { useEffect, useRef, useState } from "react";

declare global {
  interface Window { turnstile?: { render: (el: HTMLElement, opts: { sitekey: string; callback: (token: string) => void }) => void } }
}

/** Renders the Turnstile widget into `ref` once the site key is known; the email OTP start requires its token
 * unless the site key is empty (Turnstile off). */
export function useTurnstile(siteKey: string | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const [token, setToken] = useState("");
  useEffect(() => {
    if (!siteKey || !ref.current) return;
    const el = ref.current;
    const render = () => window.turnstile?.render(el, { sitekey: siteKey, callback: setToken });
    if (window.turnstile) return void render();
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
    s.async = true;
    s.onload = render;
    document.head.appendChild(s);
  }, [siteKey]);
  // An empty site key (config loaded) turns the check off; undefined means the config is still loading
  return { ref, token, ready: siteKey === "" || !!token };
}
