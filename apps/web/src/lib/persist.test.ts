import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

let account: string | null | undefined = "a1";
const fresh = { items: [{ id: "new" }, { id: "p1" }], nextCursor: null };
vi.mock("./api.ts", () => ({ storedAccount: () => account, onAuthChange: () => () => {}, api: async () => fresh }));
const { refreshRestoredFeed, restore, save, showHeldFeed } = await import("./persist.ts");

const store = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
const win = Object.assign(new EventTarget(), { scrollY: 0 });
vi.stubGlobal("window", win);
vi.stubGlobal("location", { pathname: "/" });

const FEED = ["feed", "for-you"];
const page = (id: string) => ({ items: [{ id }], nextCursor: "c" });
const filled = (status = "active") => {
  const qc = new QueryClient();
  qc.setQueryData(["me"], { id: "a1", status });
  qc.setQueryData(["conversations", null], { pages: [page("c1")], pageParams: [null] });
  qc.setQueryData(FEED, { pages: [page("p1"), page("p2")], pageParams: [null, "c"] });
  return qc;
};
const reopened = () => {
  const qc = new QueryClient();
  restore(qc);
  return qc;
};
const ids = (qc: QueryClient) => qc.getQueryData<{ pages: Array<{ items: Array<{ id: string }> }> }>(FEED)?.pages.map((p) => p.items.map((x) => x.id));

describe("the last screen kept on the device", () => {
  beforeEach(() => {
    store.clear();
    account = "a1";
    win.scrollY = 0;
  });

  it("comes back for the same account, with the first page of lists", () => {
    save(filled());
    const qc = reopened();
    expect(ids(qc)).toEqual([["p1"]]);
    expect(qc.getQueryData(["me"])).toMatchObject({ id: "a1" });
  });

  it("never shows one account's data to another or to a visitor, or after a week", () => {
    save(filled());
    for (const other of ["a2", null, undefined]) {
      account = other;
      expect(reopened().getQueryCache().getAll()).toHaveLength(0);
    }
    account = "a1";
    vi.useFakeTimers({ now: Date.now() + 8 * 86_400_000 });
    expect(reopened().getQueryCache().getAll()).toHaveLength(0);
    vi.useRealTimers();
  });

  it("keeps nothing personal for a visitor, and nothing when the account does not match or is suspended", () => {
    account = "a2";
    save(filled());
    account = "a1";
    save(filled("suspended"));
    expect(store.size).toBe(0);
    account = null;
    save(filled());
    const qc = reopened();
    expect(ids(qc)).toEqual([["p1"]]);
    expect(qc.getQueryData(["me"])).toBeUndefined();
    expect(qc.getQueryData(["conversations", null])).toBeUndefined();
  });

  it("swaps the fresh feed in at the top, and holds it for someone reading", async () => {
    save(filled());
    const top = reopened();
    await refreshRestoredFeed(top);
    expect(ids(top)).toEqual([["new", "p1"]]);
    const reading = reopened();
    win.scrollY = 900;
    await refreshRestoredFeed(reading);
    expect(ids(reading)).toEqual([["p1"]]);
    expect(showHeldFeed()).toBe(true);
    expect(ids(reading)).toEqual([["new", "p1"]]);
    expect(refreshRestoredFeed(reading)).toBe(false);
  });
});
