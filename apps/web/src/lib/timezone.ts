/** This device's IANA time zone, sent on sign-in and offered in settings; undefined where the browser gives none. */
export function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}
