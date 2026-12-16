import { useEffect, useRef, useState } from "react";

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: { sitekey: string; appearance: "interaction-only"; callback: (token: string) => void; "expired-callback": () => void; "error-callback": () => void }) => string;
      reset: (id: string) => void;
      remove: (id: string) => void;
    };
  }
}

/** Renders the Turnstile widget into `ref` once the site key is known; the email OTP start requires its token
 * unless the site key is empty (Turnstile off). */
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
