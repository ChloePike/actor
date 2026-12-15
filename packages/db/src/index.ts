/**
 * Thin SQL helpers: plain SQL with bound parameters, no ORM (query builders run on every request and cost CPU).
 * Conventions:
 * - multiple writes in one request go through batch(): one round trip, transactional
 * - lists always use cursor pagination backed by the covering indexes in the migrations
 */
export type Db = D1Database | D1DatabaseSession;

export async function one<T>(db: Db, sql: string, ...params: unknown[]): Promise<T | null> {
  return db.prepare(sql).bind(...params).first<T>();
}

export async function many<T>(db: Db, sql: string, ...params: unknown[]): Promise<T[]> {
  const r = await db.prepare(sql).bind(...params).all<T>();
  return r.results;
}

export async function run(db: Db, sql: string, ...params: unknown[]): Promise<D1Result> {
  return db.prepare(sql).bind(...params).run();
}

export function stmt(db: Db, sql: string, ...params: unknown[]): D1PreparedStatement {
  return db.prepare(sql).bind(...params);
}

export async function batch(db: Db, statements: D1PreparedStatement[]): Promise<D1Result[]> {
  if (statements.length === 0) return [];
  return db.batch(statements);
}

/** Builds (?, ?, ?) placeholders for IN queries; capped at 100 to stay under D1's bound-parameter limit */
export function placeholders(n: number): string {
  if (n < 1 || n > 100) throw new Error(`placeholders: ${n} out of range`);
  return Array.from({ length: n }, () => "?").join(", ");
}

/**
 * Turns user input into an FTS5 MATCH expression for the trigram tokenizer, or null when nothing searchable is left.
 * Every term becomes a double-quoted string, so FTS5 syntax in the input (AND/OR/NOT/NEAR, column filters,
 * `*`, `^`, parentheses) is matched literally instead of being parsed. Terms shorter than 3 characters are dropped:
 * trigram can never match them, and one such term would make the whole implicit-AND query return nothing.
 */
export function ftsQuery(input: string, maxTerms = 5): string | null {
  const text = Array.from(input.normalize("NFKC")).slice(0, 100).join("");
  const terms = new Set<string>();
  for (const term of text.split(/[\s\p{Cc}]+/u)) {
    if (Array.from(term).length >= 3) terms.add(term);
    if (terms.size === maxTerms) break;
  }
  return terms.size ? [...terms].map((t) => `"${t.replaceAll('"', '""')}"`).join(" ") : null;
}

export const MIGRATION_DIRS = {
  core: "migrations/core",
  content: "migrations/content",
  commerce: "migrations/commerce",
} as const;
