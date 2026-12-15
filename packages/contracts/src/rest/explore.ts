import * as v from "valibot";
import type { AccountSummary } from "./common.ts";

/** Account in rankings and search results */
export interface AccountCard extends AccountSummary {
  bio: string;
  followers: number;
  /** null for signed-out viewers and for the viewer's own account */
  following: boolean | null;
}

/** Explore "Rising" Characters: net new followers over the last 7 days */
export interface RisingCharacterCard extends AccountCard {
  growth: number;
}

/** A topic tag in a URL: the leading # is optional, NFKC like extracted hashtags */
export const TopicTag = v.pipe(v.string(), v.trim(), v.transform((s) => s.replace(/^#/, "").normalize("NFKC")), v.minLength(1), v.maxLength(50));

export interface TopicView {
  /** Without the leading # */
  tag: string;
  posts: number;
}

export type AccountSearchKind = "human" | "character";
