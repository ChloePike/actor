import { hashKey, type Query, type QueryClient } from "@tanstack/react-query";
import { onAuthChange, refused, storedAccount } from "./api.ts";
import { BUILD, firstPage, MAX_AGE_MS } from "./persist.ts";

// Posts, profiles and lists seen lately, kept in IndexedDB: opened again they show at once (offline too) and refresh
// behind it. The same rules as the last screen (persist.ts): one account, one build, a week, gone at sign-out.
// Left out: chats (private), money and settings, drama (its posters have short-lived links) and Nearby (the key holds
// where the viewer was).

const KEPT = new Set(["post", "replies", "profile", "topic", "explore", "featured", "notifications", "bookmarks"]);
const NOT_KEPT = new Set<unknown>(["nearby", "drama", "series", "acting"]);
export const kept = (key: readonly unknown[]) => (KEPT.has(key[0] as string) && !NOT_KEPT.has(key.at(-1)) && !NOT_KEPT.has(key[1])) || (key[0] === "feed" && key[1] === "following");
const MAX_ENTRIES = 150;
/** Put back for something opened later than the default cache time (5 minutes) after the start */
const KEEP_IN_MEMORY_MS = 3_600_000;
const WRITE_AFTER_MS = 1000;

interface Entry {
  hash: string;
  key: unknown[];
  data: unknown;
  at: number;
  owner: string | null;
  build: string;
}

const done = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));

let db: Promise<IDBDatabase> | null = null;
const open = () =>
  (db ??= new Promise((resolve, reject) => {
    const r = indexedDB.open("content", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("entries", { keyPath: "hash" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
const entries = async (mode: IDBTransactionMode) => (await open()).transaction("entries", mode).objectStore("entries");

let puttingBack = false;

async function putBack(qc: QueryClient, owner: string | null): Promise<void> {
  const all = (await done((await entries("readonly")).getAll())) as Entry[];
  const good = all.filter((e) => e.owner === owner && e.build === BUILD && Date.now() - e.at < MAX_AGE_MS).sort((a, b) => b.at - a.at).slice(0, MAX_ENTRIES);
  // Signed out or in as someone else while this was read
  if (storedAccount() !== owner) return;
  puttingBack = true;
  for (const e of good) {
    if (qc.getQueryData(e.key) === undefined) qc.getQueryCache().build(qc, { queryKey: e.key, gcTime: KEEP_IN_MEMORY_MS }).setData(e.data, { updatedAt: e.at, manual: true });
  }
  puttingBack = false;
  if (good.length === all.length) return;
  const keep = new Set(good.map((e) => e.hash));
  const store = await entries("readwrite");
  for (const e of all) if (!keep.has(e.hash)) store.delete(e.hash);
}

export function keepContent(qc: QueryClient): void {
  if (typeof indexedDB === "undefined") return;
  // Whose content the query cache holds; undefined: not known, so nothing is written
  let owner = storedAccount();
  const changed = new Map<string, Query>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const write = async () => {
    clearTimeout(timer);
    timer = undefined;
    const queries = [...changed.values()];
    changed.clear();
    if (!queries.length || owner === undefined || storedAccount() !== owner) return;
    const by = owner;
    const store = await entries("readwrite");
    // Another tab may have signed out meanwhile
    if (storedAccount() !== by) return;
    for (const q of queries) {
      const { data, dataUpdatedAt: at, error } = q.state;
      // Refused now (deleted, taken down, private): not shown from here again
      if (data === undefined || refused(error)) store.delete(q.queryHash);
      else store.put({ hash: hashKey(q.queryKey), key: [...q.queryKey], data: firstPage(data), at, owner: by, build: BUILD } satisfies Entry);
    }
  };

  if (owner !== undefined) void putBack(qc, owner).catch(() => {});
  qc.getQueryCache().subscribe((e) => {
    if (puttingBack || e.type !== "updated" || (e.action.type !== "success" && e.action.type !== "error") || !kept(e.query.queryKey)) return;
    // A connection that failed says nothing about the content
    if (e.action.type === "error" && !refused(e.action.error)) return;
    // Still running for an account whose cache was cleared
    if (qc.getQueryCache().get(e.query.queryHash) !== e.query) return;
    changed.set(e.query.queryHash, e.query);
    timer ??= setTimeout(() => void write().catch(() => {}), WRITE_AFTER_MS);
  });
  document.addEventListener("visibilitychange", () => document.hidden && void write().catch(() => {}));
  onAuthChange((signedIn) => {
    owner = signedIn ? storedAccount() : undefined;
    if (signedIn) return;
    changed.clear();
    void entries("readwrite").then((s) => s.clear()).catch(() => {});
  });
}
