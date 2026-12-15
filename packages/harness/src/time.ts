/** YYYY-MM-DD for an instant in an IANA time zone. Falls back to UTC for unknown zones. */
export function localDay(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** Adds whole days to a YYYY-MM-DD string. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "Tue 1:14 AM" style time in the user's zone, for the prompt. */
export function localClock(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", minute: "2-digit" }).format(at);
  } catch {
    return at.toISOString();
  }
}

/** Human description of a gap, used so Characters notice absences ("you disappeared for 3 days"). */
export function describeGap(ms: number): string {
  const min = Math.round(ms / 60000);
  if (min < 2) return "just now";
  if (min < 60) return `${min} minutes`;
  const h = Math.round(min / 60);
  if (h < 36) return `${h} hour${h === 1 ? "" : "s"}`;
  const d = Math.round(h / 24);
  return `${d} days`;
}

/** Hour of day (0-23) for an instant in an IANA time zone. Falls back to UTC for unknown zones. */
export function localHour(at: Date, timeZone: string): number {
  try {
    return Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(at));
  } catch {
    return at.getUTCHours();
  }
}

/** "Tuesday 2026-11-17": the user's local date as the memory extractor reads it. */
export function todayFor(now: Date, timeZone: string): string {
  let weekday: string;
  try {
    weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone }).format(now);
  } catch {
    weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" }).format(now);
  }
  return `${weekday} ${localDay(now, timeZone)}`;
}
