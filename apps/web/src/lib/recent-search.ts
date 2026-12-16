/** Board SearchRecent: what this device searched for lately (queries, topics, accounts), newest first. */
export type RecentSearch =
  | { type: "query"; q: string }
  | { type: "topic"; tag: string }
  | { type: "account"; username: string; displayName: string };

const KEY = "recentSearches";
const MAX = 10;

const same = (a: RecentSearch, b: RecentSearch) =>
  a.type === b.type && (a.type === "query" ? a.q === (b as typeof a).q : a.type === "topic" ? a.tag === (b as typeof a).tag : a.username === (b as typeof a).username);

export function recentSearches(): RecentSearch[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? (v as RecentSearch[]) : [];
  } catch {
    return [];
  }
}

export function rememberSearch(item: RecentSearch): void {
  const next = [item, ...recentSearches().filter((x) => !same(x, item))].slice(0, MAX);
  localStorage.setItem(KEY, JSON.stringify(next));
}

export function clearRecentSearches(): void {
  localStorage.removeItem(KEY);
}
