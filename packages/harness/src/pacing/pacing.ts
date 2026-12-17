import { config } from "../config";

// How long a Character takes to read, think and type, so replies arrive like a person texting. All times in ms.

export type Rand = () => number;

const between = (range: readonly [number, number], r: Rand) => (range[0] + (range[1] - range[0]) * r()) * 1000;

/** `instant` (tests, local runs) makes every delay zero. */
export function pacer(instant: boolean, r: Rand) {
  const p = config.pacing;
  const zero = () => 0;
  return {
    /** Delivery to "Read". */
    read: instant ? zero : () => between(p.readSeconds, r),
    /** A follow-up text while the Character already has the chat open. */
    reread: instant ? zero : () => between(p.rereadSeconds, r),
    /** Their answer to a text the Character sent moments ago: read, and typing started, with the phone still in hand. */
    liveRead: instant ? zero : () => between(p.liveReadSeconds, r),
    liveThink: instant ? zero : () => between(p.liveThinkSeconds, r),
    /** "Read" to starting to type, as planned before the reply is written. */
    think: instant ? zero : () => between(p.thinkSeconds, r),
    /** The wait the reply's plan chose after reading (`plan.delaySeconds`), up to `pauseMaxSeconds`. */
    delay: instant ? zero : (seconds: number) => Math.min(Math.max(0, seconds), p.pauseMaxSeconds) * 1000,
    /** How long one bubble takes to type. */
    typing: instant
      ? zero
      : (text: string) => {
          const s = (text.length / p.charsPerSecond) * (1 + p.typingJitter * (2 * r() - 1));
          return Math.min(p.maxTypingSeconds, Math.max(p.minTypingSeconds, s)) * 1000;
        },
    gap: instant ? zero : () => between(p.bubbleGapSeconds, r),
  };
}
export type Pacer = ReturnType<typeof pacer>;

/**
 * Whether a message is read and answered at the live pace: among the person's first texts in the chat (`texts` counts
 * theirs so far, this one too), or sent within `config.pacing.liveSeconds` of the Character's last one.
 */
export const isLive = (texts: number, sinceLastMs: number | null): boolean =>
  texts <= config.pacing.liveFirstTexts || (sinceLastMs !== null && sinceLastMs < config.pacing.liveSeconds * 1000);

/**
 * Read and typing-start times for a message delivered at `now`, capped at `config.pacing.maxWaitSeconds`. `live`:
 * see `isLive`.
 */
export function plan(pace: Pacer, now: number, alreadyRead: boolean, live = false): { readAt: number; typingAt: number } {
  const readAt = now + (live ? pace.liveRead() : alreadyRead ? pace.reread() : pace.read());
  const typingAt = Math.min(readAt + (live ? pace.liveThink() : pace.think()), now + config.pacing.maxWaitSeconds * 1000);
  return { readAt: Math.min(readAt, typingAt), typingAt };
}

/**
 * When each bubble lands if typing starts at `start`: type one, land it, pause, type the next. `typingSince`: typing
 * has shown since then (while the reply was written), which counts toward the first bubble; none lands before `start`,
 * and the ones after keep their spacing.
 */
export function bubbleTimes(pace: Pacer, bodies: string[], start: number, typingSince = start): number[] {
  const from = Math.min(typingSince, start);
  const out: number[] = [];
  let t = from;
  bodies.forEach((b, i) => {
    t += (i ? pace.gap() : 0) + pace.typing(b);
    out.push(Math.max(t, (out[i - 1] ?? from - 1) + 1)); // strictly increasing, so the order survives
  });
  const behind = start - (out[0] ?? start);
  return behind > 0 ? out.map((x) => x + behind) : out;
}
