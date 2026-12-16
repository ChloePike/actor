/**
 * Per-account recommendation state, stored in the account's UserHub (SQLite): the interest vector, author affinity,
 * what the feeds already served, and the current ranked list of each feed. It takes a plain SQL function so the
 * Durable Object and the tests run the same code.
 */

/** "short": the Shorts "For you", ranked from posts that are Shorts */
export type Feed = "post" | "series" | "short";
export type Source = "vector" | "follow" | "affinity" | "topic" | "creator" | "trending" | "explore" | "promoted";

/** One entry of a ranked list: item id, author, score and the source that brought it in (logged with impressions) */
export interface ListItem {
  id: string;
  a: string;
  s: number;
  src: Source;
}

export interface Profile {
  /** Decayed sum of the embeddings the account interacted with; null before the first signal with a vector */
  interest: number[] | null;
  /** Decayed sum of the embeddings of items marked "not interested"; null when there are none */
  avoid: number[] | null;
  /** Authors by decayed affinity, highest first; "not interested" can push an author below zero */
  affinity: Array<{ id: string; score: number }>;
  /** Items served within the seen window, and items marked "not interested" (kept until the cap pushes them out) */
  seen: string[];
  /** Authors marked "stop recommending this account": none of their items are candidates in either feed */
  hiddenAuthors: string[];
  /** Recent posts from followed accounts (home feed only; filled in by the UserHub from its timeline) */
  followed?: Array<{ id: string; authorId: string }>;
}

export interface ReadRequest {
  /** From the page cursor; null on a first page */
  listId: string | null;
  offset: number;
  limit: number;
  /** A first page reuses the cached list while it is younger than this */
  maxAgeMs: number;
  seenTtlMs: number;
  affinityHalfLifeMs: number;
  affinityLimit: number;
  /** Followed posts older than this are not candidates */
  since: number;
  now: number;
}

export type ReadResult = { hit: { listId: string; items: ListItem[]; offset: number; total: number } } | { miss: Profile };

export interface SignalInput {
  authorId: string | null;
  vector: number[] | null;
  weight: number;
  /**
   * "Not interested" in this item: the vector goes to the avoid sum instead of the interest, the weight is taken off
   * the author's affinity, the item is never recommended again and the feed's cached list is dropped, so the next
   * page is ranked with the change.
   */
  negative?: { feed: Feed; itemId: string };
  /** "Stop recommending this account" (authorId): affinity down as for "not interested", the author is left out of both feeds and the cached lists are dropped */
  hideAuthor?: boolean;
  now: number;
  interestHalfLifeMs: number;
  affinityHalfLifeMs: number;
}

/** The state as the domain reaches it: one store, addressed by account (UserHub RPC in the Workers). */
export interface RecommendStore {
  read(accountId: string, feed: Feed, req: ReadRequest): Promise<ReadResult>;
  write(accountId: string, feed: Feed, list: { listId: string; items: ListItem[]; served: number; now: number }): Promise<void>;
  signal(accountId: string, input: SignalInput): Promise<void>;
}

export type SqlExec = (sql: string, ...params: Array<string | number | null>) => Array<Record<string, unknown>>;

const AFFINITY_CAP = 500;
const SEEN_CAP = 2000;
const HIDDEN_CAP = 500;

export function decay(halfLifeMs: number, elapsedMs: number): number {
  return halfLifeMs > 0 && elapsedMs > 0 ? Math.pow(2, -elapsedMs / halfLifeMs) : 1;
}

function unit(v: number[]): number[] {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n);
  return n > 0 ? v.map((x) => x / n) : v;
}

export class RecommendState {
  constructor(private readonly sql: SqlExec) {
    for (const ddl of [
      "CREATE TABLE IF NOT EXISTS rec_interest (id INTEGER PRIMARY KEY CHECK (id = 1), vec TEXT NOT NULL, at INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS rec_affinity (author_id TEXT PRIMARY KEY, score REAL NOT NULL, at INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS rec_seen (feed TEXT NOT NULL, item_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (feed, item_id))",
      "CREATE INDEX IF NOT EXISTS rec_seen_at ON rec_seen (feed, at DESC)",
      "CREATE TABLE IF NOT EXISTS rec_list (feed TEXT PRIMARY KEY, list_id TEXT NOT NULL, items TEXT NOT NULL, pos INTEGER NOT NULL, at INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS rec_avoid (id INTEGER PRIMARY KEY CHECK (id = 1), vec TEXT NOT NULL, at INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS rec_hidden (feed TEXT NOT NULL, item_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (feed, item_id))",
      "CREATE TABLE IF NOT EXISTS rec_hidden_authors (author_id TEXT PRIMARY KEY, at INTEGER NOT NULL)",
    ])
      sql(ddl);
  }

  /**
   * The next slice of the cached list, marked as seen; or, when there is none to continue (new cursor-less visit
   * after the cache aged out, a cursor from a replaced list, the end of the list), the profile to rank a new one.
   */
  read(feed: Feed, req: ReadRequest): ReadResult {
    const row = this.sql("SELECT list_id, items, pos, at FROM rec_list WHERE feed = ?", feed)[0] as { list_id: string; items: string; pos: number; at: number } | undefined;
    if (row) {
      const items = JSON.parse(row.items) as ListItem[];
      const start = req.listId === null ? (req.now - row.at < req.maxAgeMs ? row.pos : -1) : req.listId === row.list_id ? req.offset : -1;
      if (start >= 0 && start < items.length) {
        const slice = items.slice(start, start + req.limit);
        this.markServed(feed, slice, Math.max(row.pos, start + slice.length), req.now);
        return { hit: { listId: row.list_id, items: slice, offset: start, total: items.length } };
      }
    }
    return { miss: this.profile(feed, req) };
  }

  write(feed: Feed, list: { listId: string; items: ListItem[]; served: number; now: number }): void {
    this.sql(
      "INSERT INTO rec_list (feed, list_id, items, pos, at) VALUES (?, ?, ?, 0, ?) ON CONFLICT(feed) DO UPDATE SET list_id = excluded.list_id, items = excluded.items, pos = 0, at = excluded.at",
      feed,
      list.listId,
      JSON.stringify(list.items),
      list.now,
    );
    this.markServed(feed, list.items.slice(0, list.served), list.served, list.now);
  }

  signal(s: SignalInput): void {
    if (s.vector?.length) {
      // Both sums live in a one-row table of the same shape.
      const table = s.negative ? "rec_avoid" : "rec_interest";
      const row = this.sql(`SELECT vec, at FROM ${table} WHERE id = 1`)[0] as { vec: string; at: number } | undefined;
      const v = unit(s.vector);
      const old = row ? (JSON.parse(row.vec) as number[]) : null;
      const k = row ? decay(s.interestHalfLifeMs, s.now - row.at) : 0;
      const next = v.map((x, i) => Math.round(((old && old.length === v.length ? old[i]! * k : 0) + x * s.weight) * 1e5) / 1e5);
      this.sql(`INSERT INTO ${table} (id, vec, at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET vec = excluded.vec, at = excluded.at`, JSON.stringify(next), s.now);
    }
    if (s.negative) {
      const { feed, itemId } = s.negative;
      this.sql("INSERT INTO rec_hidden (feed, item_id, at) VALUES (?, ?, ?) ON CONFLICT(feed, item_id) DO UPDATE SET at = excluded.at", feed, itemId, s.now);
      this.sql("DELETE FROM rec_hidden WHERE feed = ? AND item_id NOT IN (SELECT item_id FROM rec_hidden WHERE feed = ? ORDER BY at DESC LIMIT ?)", feed, feed, HIDDEN_CAP);
      this.sql("DELETE FROM rec_list WHERE feed = ?", feed);
    }
    if (s.hideAuthor && s.authorId) {
      this.sql("INSERT INTO rec_hidden_authors (author_id, at) VALUES (?, ?) ON CONFLICT(author_id) DO UPDATE SET at = excluded.at", s.authorId, s.now);
      this.sql("DELETE FROM rec_hidden_authors WHERE author_id NOT IN (SELECT author_id FROM rec_hidden_authors ORDER BY at DESC LIMIT ?)", HIDDEN_CAP);
      this.sql("DELETE FROM rec_list");
    }
    if (s.authorId) {
      const row = this.sql("SELECT score, at FROM rec_affinity WHERE author_id = ?", s.authorId)[0] as { score: number; at: number } | undefined;
      const score = (row ? row.score * decay(s.affinityHalfLifeMs, s.now - row.at) : 0) + (s.negative || s.hideAuthor ? -s.weight : s.weight);
      this.sql("INSERT INTO rec_affinity (author_id, score, at) VALUES (?, ?, ?) ON CONFLICT(author_id) DO UPDATE SET score = excluded.score, at = excluded.at", s.authorId, score, s.now);
      if (!row && (this.sql("SELECT COUNT(*) AS n FROM rec_affinity")[0]!.n as number) > AFFINITY_CAP) {
        const weakest = this.affinity(s.affinityHalfLifeMs, s.now).slice(AFFINITY_CAP);
        for (const { id } of weakest) this.sql("DELETE FROM rec_affinity WHERE author_id = ?", id);
      }
    }
  }

  private profile(feed: Feed, req: ReadRequest): Profile {
    this.sql("DELETE FROM rec_seen WHERE feed = ? AND at < ?", feed, req.now - req.seenTtlMs);
    const interest = this.sql("SELECT vec FROM rec_interest WHERE id = 1")[0] as { vec: string } | undefined;
    const avoid = this.sql("SELECT vec FROM rec_avoid WHERE id = 1")[0] as { vec: string } | undefined;
    const seen = this.sql(
      "SELECT item_id FROM rec_hidden WHERE feed = ?1 UNION SELECT item_id FROM (SELECT item_id FROM rec_seen WHERE feed = ?1 ORDER BY at DESC LIMIT ?2)",
      feed,
      SEEN_CAP,
    ).map((r) => r.item_id as string);
    return {
      interest: interest ? (JSON.parse(interest.vec) as number[]) : null,
      avoid: avoid ? (JSON.parse(avoid.vec) as number[]) : null,
      affinity: this.affinity(req.affinityHalfLifeMs, req.now).slice(0, req.affinityLimit),
      seen,
      hiddenAuthors: this.sql("SELECT author_id FROM rec_hidden_authors").map((r) => r.author_id as string),
    };
  }

  /** Every author with its decayed score, highest first (the table is capped, so this stays small). */
  private affinity(halfLifeMs: number, now: number): Array<{ id: string; score: number }> {
    return this.sql("SELECT author_id, score, at FROM rec_affinity")
      .map((r) => ({ id: r.author_id as string, score: (r.score as number) * decay(halfLifeMs, now - (r.at as number)) }))
      .sort((a, b) => b.score - a.score);
  }

  private markServed(feed: Feed, items: ListItem[], pos: number, now: number): void {
    for (const it of items) this.sql("INSERT INTO rec_seen (feed, item_id, at) VALUES (?, ?, ?) ON CONFLICT(feed, item_id) DO UPDATE SET at = excluded.at", feed, it.id, now);
    this.sql("UPDATE rec_list SET pos = ? WHERE feed = ?", pos, feed);
  }
}
