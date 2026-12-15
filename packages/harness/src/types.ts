// Domain types shared by the pure modules. Persistence shapes live in the apps.

/** A Character as a reply prompt sees it: its account names and the persona its owner wrote. */
export interface CharacterProfile {
  id: string;
  username: string;
  displayName: string;
  /** The owner's description, in their words (`characters.persona`). */
  persona: string;
  /** Speaking style keys, topics and appearance from the Character studio, when set. */
  style?: string[];
  topics?: string[];
  appearance?: string;
}

export interface Memory {
  id: string;
  /** "global" or a Character id. */
  scope: string;
  text: string;
  createdAt: string;
  updatedAt?: string;
  /** Who it is about: the user (the default), or the Character's own words about itself and its promises to them. */
  subject?: "user" | "character" | "promise";
  /** 1 to 3; 3 always stays in a reply's prompt (memory/select.ts). */
  importance?: number;
  /** The user's local date (YYYY-MM-DD) of the event it is about. */
  eventAt?: string | null;
  /** Where it came from: chat or user. */
  source?: string;
  /** The extractor's tag for how it felt to the person (memory/extract.ts FEELINGS), or null. */
  feeling?: string | null;
  /** Times a reply brought it up. */
  recalledCount?: number;
  /** Let go by the nightly pass (memory/night.ts): leaves the core first and is a candidate again only on a strong cue (memory/pool.ts). */
  faded?: number;
  /** The person asked not to have it brought up again: never a candidate. */
  quiet?: number;
  /** A gist the nightly pass folded from these notes (ids of the originals, which stay hidden while it stands). */
  mergedFrom?: string[] | null;
  /** Theirs alone: a game, rule or running joke between them and its state, or a line of the user's in their words (memory/alive.ts). */
  ours?: number;
}

export interface ChatLine {
  /** "user" for the human, otherwise the Character's display name. */
  speaker: string;
  isUser: boolean;
  body: string;
  createdAt: string;
  /** The classifier read this text of theirs as heavy when it was answered. */
  heavy?: boolean;
  /** The language this text of theirs asked the Character to text in, as the classifier read it. */
  asksLanguage?: string;
}

export interface UserContext {
  callMe: string;
  timezone: string;
  /** YYYY-MM-DD, when known. */
  birthdate: string | null;
  /** Where they are (ISO 3166-1 alpha-2), when known: picks the crisis line a Character gives. */
  country?: string | null;
  /**
   * The signals a reply weighs to pick a crisis line itself (`CRISIS_LINES`), told only for that: the country their
   * connection is from, and one they said they were in, with when.
   */
  whereabouts?: { connection: string | null; said: string | null; saidAt: string | null };
}
