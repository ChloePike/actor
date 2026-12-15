/** Google OAuth redirect, for signing in and for linking Google to the signed-in account (Settings, Account). */
export type GoogleMode = "signin" | "link";

export function startGoogle(clientId: string, mode: GoogleMode): void {
  const state = crypto.randomUUID();
  sessionStorage.setItem("oauth_state", state);
  sessionStorage.setItem("oauth_mode", mode);
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.search = new URLSearchParams({ client_id: clientId, redirect_uri: `${location.origin}/auth/google`, response_type: "code", scope: "openid email profile", state, prompt: "select_account" }).toString();
  location.assign(u.toString());
}

/** The redirect's code, once: null when the state does not match the one this tab started with. */
export function takeGoogleRedirect(): { code: string; mode: GoogleMode } | null {
  const p = new URLSearchParams(location.search);
  const expected = sessionStorage.getItem("oauth_state");
  const mode = sessionStorage.getItem("oauth_mode") === "link" ? "link" : "signin";
  sessionStorage.removeItem("oauth_state");
  sessionStorage.removeItem("oauth_mode");
  const code = p.get("code");
  return code && expected && p.get("state") === expected ? { code, mode } : null;
}
