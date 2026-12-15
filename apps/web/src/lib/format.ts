/** Locale-aware relative time using Intl (no copy in code). */
export function relativeTime(iso: string | number, locale = document.documentElement.lang || undefined): string {
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  const s = Math.round((t - Date.now()) / 1000);
  const fmt = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" });
  const abs = Math.abs(s);
  if (abs < 60) return fmt.format(s, "second");
  if (abs < 3600) return fmt.format(Math.round(s / 60), "minute");
  if (abs < 86400) return fmt.format(Math.round(s / 3600), "hour");
  if (abs < 7 * 86400) return fmt.format(Math.round(s / 86400), "day");
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(t);
}

export function clockTime(ms: number, locale = document.documentElement.lang || undefined): string {
  return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(ms);
}

/** Minor units (cents) to a localized price; currencies with other exponents are handled by Intl */
export function money(minor: number, currency: string, locale = document.documentElement.lang || undefined): string {
  const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(minor / 10 ** digits);
}

export function shortDate(ms: number, locale = document.documentElement.lang || undefined): string {
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }).format(ms);
}

/** Counts in lists ("1.2K", locale-specific units) */
export function compactNumber(n: number, locale = document.documentElement.lang || undefined): string {
  return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

/** Planned publish time in the content queue ("Wed, Dec 16, 21:00") */
export function plannedTime(ms: number, locale = document.documentElement.lang || undefined): string {
  return new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(ms);
}

/** Value for <input type="datetime-local"> in the viewer's time zone */
export function localInputValue(ms: number): string {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}
