import * as v from "valibot";

/** Time-ordered ID (see @app/core ids) */
export const Id = v.pipe(v.string(), v.regex(/^[0-9a-z]{16,32}$/));
export const Username = v.pipe(v.string(), v.trim(), v.toLowerCase(), v.regex(/^[a-z0-9_]{3,20}$/, "username must be 3-20 letters, digits or underscores"));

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
