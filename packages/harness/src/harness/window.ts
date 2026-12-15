// Where the chat history a reply sees starts: chosen so consecutive turns share a cached prefix.
import { config } from "../config";
import { localDay } from "../time";

/**
 * Index of the first message to include from a conversation of `total` messages. Keeps at least
 * `min` messages and moves the start only in steps of `chunk`, so consecutive turns share a prefix.
 */
export function historyWindowStart(total: number, min: number = config.harness.recentMessages, chunk: number = config.harness.historyChunk): number {
  if (total <= min) return 0;
  return Math.floor((total - min) / chunk) * chunk;
}

/**
 * Index of the first message of today (their day) or of the session going on now, whichever is earlier, less
 * `carry` messages before it. `createdAt` is oldest first. Stays put through a session, so the prefix stays cached.
 */
export function sessionWindowStart(createdAt: string[], now: Date, timeZone: string, gapHours: number = config.harness.sessionGapHours, carry: number = config.harness.carryMessages): number {
  const today = localDay(now, timeZone);
  let start = createdAt.length;
  while (start > 0) {
    const prev = Date.parse(createdAt[start - 1]!);
    const next = start < createdAt.length ? Date.parse(createdAt[start]!) : now.getTime();
    if (next - prev >= gapHours * 3600_000 && localDay(new Date(prev), timeZone) < today) break;
    start--;
  }
  return Math.max(0, start - carry);
}
