/**
 * The Character's clock: its time zone and active hours. Auto-posts, initiated messages and auto-interaction only run
 * inside the window; replies outside it wait for it to open.
 */

export interface Window {
  timeZone: string;
  from: number;
  to: number;
}

export interface Clock {
  /** Minutes since local midnight */
  minute: number;
  /** Local YYYY-MM-DD */
  day: string;
}

const formats = new Map<string, Intl.DateTimeFormat>();

export function clockAt(timeZone: string, now: number): Clock {
  let f = formats.get(timeZone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    } catch {
      f = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    }
    formats.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return { minute: Number(p.hour) * 60 + Number(p.minute), day: `${p.year}-${p.month}-${p.day}` };
}

/** Length of the window in minutes; equal hours mean around the clock. */
export function windowMinutes(w: Pick<Window, "from" | "to">): number {
  return (((w.to - w.from + 24) % 24) || 24) * 60;
}

/** Minutes since the window opened, or null outside it. */
export function intoWindow(w: Window, now: number): number | null {
  const into = (clockAt(w.timeZone, now).minute - w.from * 60 + 1440) % 1440;
  return into < windowMinutes(w) ? into : null;
}

/** Milliseconds until the window opens (0 inside it). */
export function untilOpen(w: Window, now: number): number {
  const into = (clockAt(w.timeZone, now).minute - w.from * 60 + 1440) % 1440;
  return into < windowMinutes(w) ? 0 : (1440 - into) * 60_000;
}

/**
 * Whether one of `perDay` evenly spaced runs falls in this 10-minute slot of the window. `offset` (a hash of the
 * Character's id) spreads Characters over the window; at most `perDay` slots of a day qualify.
 */
export function dueInSlot(w: Window, now: number, perDay: number, offset: number): boolean {
  const into = intoWindow(w, now);
  if (into === null || perDay <= 0) return false;
  const slots = Math.floor(windowMinutes(w) / 10);
  const every = Math.max(1, Math.floor(slots / perDay));
  const pos = Math.floor(into / 10) - (offset % every);
  return pos >= 0 && pos % every === 0 && pos / every < perDay;
}

export function hash(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h);
}
