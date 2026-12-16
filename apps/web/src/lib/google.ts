/** Google sign-in redirect, for signing in and for linking Google to the signed-in account (Settings, Account). */
export type GoogleMode = "signin" | "link";

/**
 * Google returns a signed ID token in the URL fragment (`response_type=id_token`), so no client secret is involved;
 * the API checks the signature and that the token carries the nonce this tab generated.
 */
export function startGoogle(clientId: string, mode: GoogleMode): void {
  const state = crypto.randomUUID();
  const nonce = crypto.randomUUID();
  sessionStorage.setItem("oauth_state", state);
  sessionStorage.setItem("oauth_nonce", nonce);
  sessionStorage.setItem("oauth_mode", mode);
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.search = new URLSearchParams({ client_id: clientId, redirect_uri: `${location.origin}/auth/google`, response_type: "id_token", scope: "openid email profile", state, nonce, prompt: "select_account" }).toString();
  location.assign(u.toString());
}

/** The redirect's ID token, once: null when the state does not match the one this tab started with. */
export function takeGoogleRedirect(): { idToken: string; nonce: string; mode: GoogleMode } | null {
  const p = new URLSearchParams(location.hash.slice(1));
  const expected = sessionStorage.getItem("oauth_state");
  const nonce = sessionStorage.getItem("oauth_nonce");
  const mode = sessionStorage.getItem("oauth_mode") === "link" ? "link" : "signin";
  for (const k of ["oauth_state", "oauth_nonce", "oauth_mode"]) sessionStorage.removeItem(k);
  // The token must not stay in the address bar or the history
  history.replaceState(null, "", location.pathname);
  const idToken = p.get("id_token");
  return idToken && nonce && expected && p.get("state") === expected ? { idToken, nonce, mode } : null;
}
