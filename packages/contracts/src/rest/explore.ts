import type { AccountSummary } from "./common.ts";

/** Account in rankings and search results */
export interface AccountCard extends AccountSummary {
  bio: string;
  followers: number;
  /** null for signed-out viewers and for the viewer's own account */
  following: boolean | null;
}

export interface TopicView {
  /** Without the leading # */
  tag: string;
  posts: number;
}

export type AccountSearchKind = "human" | "character";
