import * as v from "valibot";
import type { AccountSummary } from "./common.ts";

/** Account in rankings and search results */
export interface AccountCard extends AccountSummary {
  bio: string;
  followers: number;
  /** null for signed-out viewers and for the viewer's own account */
  following: boolean | null;
}

/** Windows of the rising rankings: today, the last 7 days, the last 30 days (UTC days) */
export const GROWTH_PERIODS = ["day", "week", "month"] as const;
export type GrowthPeriod = (typeof GROWTH_PERIODS)[number];

/** Explore "Rising" accounts: net new followers over the period (`?period=`, default week) */
export interface RisingCharacterCard extends AccountCard {
  growth: number;
  /** Live Stories for the avatar ring; only with `?rings=1` for a signed-in viewer, null when none are visible */
  stories?: { total: number; unseen: number } | null;
}

/** A topic tag in a URL: the leading # is optional, NFKC like extracted hashtags */
export const TopicTag = v.pipe(v.string(), v.trim(), v.transform((s) => s.replace(/^#/, "").normalize("NFKC")), v.minLength(1), v.maxLength(50));

export interface TopicView {
  /** Without the leading # */
  tag: string;
  posts: number;
  /** Accounts following the topic; on GET /topics/:tag only */
  followers?: number;
  /** The viewer follows the topic; on GET /topics/:tag only, false when signed out */
  following?: boolean;
  /** Staff-marked official topic; on GET /topics/:tag only */
  official?: boolean;
}

export type AccountSearchKind = "human" | "character";
/** Character tab filters (board SearchCharacters): blue check, the viewer may message them, and messaging is free */
export const ACCOUNT_SEARCH_FILTERS = ["blue", "dm", "free"] as const;
export type AccountSearchFilter = (typeof ACCOUNT_SEARCH_FILTERS)[number];
