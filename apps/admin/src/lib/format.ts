import { useLocale, useT } from "@app/i18n/react";

/** Locale-aware display helpers. */
export function money(minor: number, currency: string, locale: string): string {
  const digits = new Intl.NumberFormat(locale, { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(minor / 10 ** digits);
}

export function dateTime(ms: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(ms);
}

export function date(ms: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(ms);
}

type DateT = (key: "admin.date.md" | "admin.date.ymd", vars: Record<string, string | number>) => string;

/** The boards' table dates: "13:52" today, "yesterday", then month and day (with the year when it is not this year). */
export function shortDate(ms: number, locale: string, t: DateT, now = Date.now()): string {
  const d = new Date(ms);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (ms >= startOfToday) return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);
  if (ms >= startOfToday - 86_400_000) return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-1, "day");
  const vars = { year: d.getFullYear(), month: d.getMonth() + 1, monthName: new Intl.DateTimeFormat(locale, { month: "short" }).format(ms), day: d.getDate() };
  return t(d.getFullYear() === today.getFullYear() ? "admin.date.md" : "admin.date.ymd", vars);
}

export function useShortDate(): (ms: number) => string {
  const t = useT();
  const locale = useLocale();
  return (ms) => shortDate(ms, locale, t);
}
