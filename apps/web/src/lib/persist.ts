import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { Page, PostView } from "@app/contracts";
import { api, onAuthChange, storedAccount } from "./api.ts";

// What the app shows first when it is opened again: the answers behind the first screen, kept on the device when the
// page is hidden, put back into the query cache before the router starts, and refreshed as usual behind it. They belong
// to one account and one build (another build may expect other shapes). Chats are not kept, only the list with its previews.

const STORE = "lastScreen";
export const BUILD = import.meta.url;
export const MAX_AGE_MS = 7 * 86_400_000;
const FEED = ["feed", "for-you"];
const PUBLIC = [["config"], FEED];
const PERSONAL = [["me"], ["stories", "rings"], ["conversations", null]];

interface Saved {
  build: string;
  account: string | null;
  at: number;
  data: Array<{ key: unknown[]; data: unknown; updatedAt: number }>;
}

/** Infinite lists keep their first page: that is what a refresh reads again */
export const firstPage = (data: unknown) => {
  const d = data as InfiniteData<unknown>;
  return d && typeof d === "object" && Array.isArray(d.pages) ? { pages: d.pages.slice(0, 1), pageParams: d.pageParams.slice(0, 1) } : data;
};

export function save(qc: QueryClient): void {
  const account = storedAccount();
  const me = qc.getQueryData<{ id: string; status: string }>(["me"]);
  // Not while the account is unknown, changing or in a state that redirects (sign-up, suspension)
  if (account === undefined || (account && (me?.id !== account || me.status !== "active"))) return;
  const data = (account ? [...PUBLIC, ...PERSONAL] : PUBLIC).flatMap((key) => {
    const s = qc.getQueryState(key);
    return s?.data === undefined ? [] : [{ key, data: firstPage(s.data), updatedAt: s.dataUpdatedAt }];
  });
  try {
    localStorage.setItem(STORE, JSON.stringify({ build: BUILD, account, at: Date.now(), data } satisfies Saved));
  } catch {
    /* storage full or unavailable */
  }
}

let feedRestored = false;

export function restore(qc: QueryClient): void {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? "null") as Saved | null;
    if (!s || s.build !== BUILD || s.account !== storedAccount() || Date.now() - s.at > MAX_AGE_MS) return;
    for (const { key, data, updatedAt } of s.data) {
      const feed = key[0] === "feed";
      // The feed counts as fresh, so the list does not swap itself under a reader: refreshRestoredFeed does that
      qc.setQueryData(key, data, { updatedAt: feed ? Date.now() : updatedAt });
      feedRestored ||= feed;
    }
  } catch {
    /* unreadable: start empty */
  }
}

export function keepLastScreen(qc: QueryClient): void {
  if (typeof document === "undefined") return;
  restore(qc);
  document.addEventListener("visibilitychange", () => document.hidden && save(qc));
  window.addEventListener("pagehide", () => save(qc));
  onAuthChange((signedIn) => {
    if (signedIn) return;
    try {
      localStorage.removeItem(STORE);
    } catch {
      /* storage unavailable */
    }
  });
}

const FEED_HELD = "feed-held";
/** How far down the home feed counts as reading it */
const READING_PX = 200;
let held: { put: () => void; n: number } | null = null;

/** Replaces a feed put back from the device: at once at its top, through the "new posts" row for someone reading on. False when there was none */
export function refreshRestoredFeed(qc: QueryClient): Promise<void> | false {
  if (!feedRestored) return false;
  feedRestored = false;
  return api<Page<PostView>>("/feed/for-you").then((page) => {
    const old = new Set(qc.getQueryData<InfiniteData<Page<PostView>>>(FEED)?.pages.flatMap((p) => p.items.map((x) => x.id)));
    const put = () => void qc.setQueryData(FEED, { pages: [page], pageParams: [null] });
    const n = page.items.filter((x) => !old.has(x.id)).length;
    if (location.pathname !== "/" || window.scrollY < READING_PX) return put();
    if (!n) return;
    held = { put, n };
    window.dispatchEvent(new Event(FEED_HELD));
  });
}

export function onFeedHeld(fn: (n: number) => void): () => void {
  const on = () => fn(held?.n ?? 0);
  window.addEventListener(FEED_HELD, on);
  return () => window.removeEventListener(FEED_HELD, on);
}

/** Shows the held feed; false when there is none */
export function showHeldFeed(): boolean {
  if (!held) return false;
  held.put();
  held = null;
  return true;
}
