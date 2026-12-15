import { config } from "../config";

// After a user talks about harming themselves, the Character checks in on them: once when they have gone quiet for a
// few hours, once more the next day, and never again after they say they're ok. A delayed `character.checkin` job runs
// them; this decides when.

export interface CheckIn {
  /** When they last talked about harming themselves. */
  from: string;
  /** Check-ins sent since. */
  sent: number;
  /** Their latest text in the chat. */
  lastUserAt: string | null;
  /** Their latest activity anywhere in the app. */
  lastActiveAt: string | null;
}

const HOUR = 3600_000;

/** When the next check-in falls due (ms), quiet hours aside. */
export function checkInDue(c: Pick<CheckIn, "from" | "sent" | "lastUserAt">): number {
  const { checkInQuietHours, checkInNextDayHours } = config.safety;
  const from = Date.parse(c.from);
  const quietSince = Math.max(from, c.lastUserAt ? Date.parse(c.lastUserAt) : 0) + checkInQuietHours * HOUR;
  return c.sent === 0 ? quietSince : Math.max(quietSince, from + checkInNextDayHours * HOUR);
}

/** "send" now, "wait" for a later run, or "done": nothing more to send. */
export function checkInStep(c: CheckIn, now: Date, quietHoursNow: boolean): "send" | "wait" | "done" {
  if (c.sent >= 2) return "done";
  const { checkInActiveMinutes } = config.safety;
  if (now.getTime() < checkInDue(c)) return "wait";
  // Inside quiet hours only someone who is up anyway hears from the character.
  const active = !!c.lastActiveAt && now.getTime() - Date.parse(c.lastActiveAt) <= checkInActiveMinutes * 60_000;
  return quietHoursNow && !active ? "wait" : "send";
}
