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

/** Counts in lists ("1.2K", locale-specific units) */
export function compactNumber(n: number, locale = document.documentElement.lang || undefined): string {
  return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(n);
}
