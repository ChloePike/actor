const KEY = "invite";

/** An invite link (?invite=CODE on any page) is kept until sign-up completes */
export function captureInvite(): void {
  const code = new URLSearchParams(location.search).get("invite");
  if (code && /^[A-Za-z0-9]{4,20}$/.test(code)) localStorage.setItem(KEY, code);
}

export const pendingInvite = (): string => localStorage.getItem(KEY) ?? "";
export const clearInvite = (): void => localStorage.removeItem(KEY);
