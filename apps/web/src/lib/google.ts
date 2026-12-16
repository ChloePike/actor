declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (o: { client_id: string; nonce: string; callback: (r: { credential: string }) => void; ux_mode: "popup" }) => void;
          renderButton: (el: HTMLElement, o: { theme: "outline" | "filled_black"; size: "large"; shape: "pill"; text: "continue_with"; width: number; locale: string }) => void;
        };
      };
    };
  }
}

let loading: Promise<void> | undefined;
/** Loads Google Identity Services once. */
export function loadGoogle(): Promise<void> {
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loading = undefined;
      reject(new Error("gsi"));
    };
    document.head.appendChild(s);
  });
  return loading;
}

export function isDark(): boolean {
  const theme = document.documentElement.dataset.theme;
  return theme ? theme === "dark" : !matchMedia("(prefers-color-scheme: light)").matches;
}

/** 32 hex characters, new per initialization; the API checks the ID token carries it. */
export function newNonce(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}
