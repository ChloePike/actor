/**
 * D1 read replication: every query goes through the Sessions API.
 * - reads without a bookmark use "first-unconstrained" (nearest replica)
 * - writes use "first-primary"
 * - responses carry a bookmark (x-d1-bookmark) that the client sends back, giving read-your-writes
 * Bookmarks for all databases share one header: core=<b>;content=<b>;commerce=<b>
 */
export type DbName = "core" | "content" | "commerce";
export const BOOKMARK_HEADER = "x-d1-bookmark";

export function parseBookmarks(header: string | null): Partial<Record<DbName, string>> {
  const out: Partial<Record<DbName, string>> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim() as DbName;
    const v = part.slice(eq + 1).trim();
    if ((k === "core" || k === "content" || k === "commerce") && v && v.length < 200) out[k] = v;
  }
  return out;
}

export function formatBookmarks(b: Partial<Record<DbName, string | null>>): string {
  return Object.entries(b)
    .filter(([, v]) => !!v)
    .map(([k, v]) => `${k}=${v}`)
    .join(";");
}

/**
 * Database sessions for one request, created lazily per database.
 */
export class DbSessions {
  private sessions = new Map<DbName, D1DatabaseSession>();
  constructor(
    private readonly dbs: Record<DbName, D1Database>,
    private readonly bookmarks: Partial<Record<DbName, string>>,
    private readonly write: boolean,
  ) {}

  get(name: DbName): D1DatabaseSession {
    let s = this.sessions.get(name);
    if (!s) {
      const bm = this.bookmarks[name];
      s = this.dbs[name].withSession(bm ?? (this.write ? "first-primary" : "first-unconstrained"));
      this.sessions.set(name, s);
    }
    return s;
  }

  /** Force the primary (payment webhooks, balance checks before debits) */
  primary(name: DbName): D1DatabaseSession {
    return this.dbs[name].withSession("first-primary");
  }

  bookmarkHeader(): string {
    const b: Partial<Record<DbName, string | null>> = { ...this.bookmarks };
    for (const [k, s] of this.sessions) b[k] = s.getBookmark() ?? b[k] ?? null;
    return formatBookmarks(b);
  }
}

/** Opaque cursor encoding. */
export function encodeCursor(parts: Array<string | number>): string {
  return btoa(parts.join("|")).replace(/=+$/, "");
}
export function decodeCursor(c: string | undefined | null): string[] | null {
  if (!c) return null;
  try {
    return atob(c).split("|");
  } catch {
    return null;
  }
}
