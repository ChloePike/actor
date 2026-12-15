import * as v from "valibot";

/** Time-ordered ID (see @app/core ids) */
export const Id = v.pipe(v.string(), v.regex(/^[0-9a-z]{16,32}$/));
/**
 * Telegram's username rules with a 4-character minimum: 4-32 of a-z, 0-9 and "_", starting with a letter,
 * no trailing or consecutive underscores. Case-insensitive (stored lowercase, unique NOCASE).
 */
export const USERNAME_RE = /^[a-z](?:[a-z0-9]|_(?=[a-z0-9])){3,31}$/;
export const Username = v.pipe(v.string(), v.trim(), v.toLowerCase(), v.regex(USERNAME_RE, "invalid username"));

/** An IANA time zone the runtime knows ("Europe/London"); the browser sends `Intl.DateTimeFormat().resolvedOptions().timeZone`. */
export const TimeZone = v.pipe(
  v.string(),
  v.maxLength(64),
  v.check((tz) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "unknown time zone"),
);

/** Cursor pagination (no OFFSET: D1 bills every row OFFSET skips) */
export const PageQuery = v.object({
  cursor: v.optional(v.string()),
  limit: v.optional(v.pipe(v.string(), v.transform(Number), v.integer(), v.minValue(1), v.maxValue(50)), "20"),
});

export interface Page<T> {
  items: T[];
  next: string | null;
}

export interface ApiError {
  error: { code: string; message: string; details?: unknown };
}

export type Verified = "blue" | "gold" | null;

export interface AccountSummary {
  id: string;
  kind: "human" | "character";
  username: string;
  displayName: string;
  avatar: string | null;
  verified: Verified;
  /** Creator of a Character (agency or individual) */
  creator: { id: string; username: string } | null;
}
