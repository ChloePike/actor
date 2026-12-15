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

/** True for a time zone Intl knows ("Europe/London"). */
export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Minutes since local midnight for an instant in an IANA time zone. */
function localMinutes(at: Date, timeZone: string): number {
  const [h, m] = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "numeric", hourCycle: "h23" }).format(at).split(":").map(Number);
  return h! * 60 + m!;
}

/**
 * The next instant after `now` that is `hour`:`minute` local time in `timeZone` (UTC for an unknown zone). Off by the
 * clock change on the night one falls, at most a few hours either way, which a nightly job does not mind.
 */
export function nextLocalTime(now: Date, timeZone: string, hour: number, minute = 0): Date {
  const tz = isTimeZone(timeZone) ? timeZone : "UTC";
  const midnight = now.getTime() - localMinutes(now, tz) * 60_000 - (now.getTime() % 60_000);
  const on = (days: number): number => {
    const want = hour * 60 + minute;
    const at = midnight + (days * 1440 + want) * 60_000;
    return at + (((want - localMinutes(new Date(at), tz) + 2160) % 1440) - 720) * 60_000;
  };
  const first = on(0);
  return new Date(first > now.getTime() ? first : on(1));
}
