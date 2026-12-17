import { describe, expect, it } from "vitest";
import { ConfigCache, ConfigStore, newId, idTime, signToken, verifyToken, parseBookmarks, formatBookmarks, ageOn } from "./index.ts";

describe("ids", () => {
  it("sorts by time", () => {
    const a = newId(1_700_000_000_000);
    const b = newId(1_700_000_000_001);
    expect(a < b).toBe(true);
    expect(idTime(a)).toBe(1_700_000_000_000);
    expect(a).toMatch(/^[0-9a-z]{20}$/);
  });
});

describe("tokens", () => {
  it("signs and verifies", async () => {
    const t = await signToken({ sub: "u1", sid: "s1", exp: 2_000_000_000, aud: "access" }, "secret");
    expect((await verifyToken(t, "secret", "access"))?.sub).toBe("u1");
    expect(await verifyToken(t, "other", "access")).toBeNull();
    expect(await verifyToken(t, "secret", "rt")).toBeNull();
    expect(await verifyToken(t, "secret", "access", 2_000_000_001)).toBeNull();
  });
});

describe("bookmarks", () => {
  it("round-trips", () => {
    const h = formatBookmarks({ core: "a1", content: null, commerce: "c3" });
    expect(parseBookmarks(h)).toEqual({ core: "a1", commerce: "c3" });
  });
});

describe("age", () => {
  it("computes age", () => {
    expect(ageOn("2008-12-16", new Date("2026-12-15T00:00:00Z"))).toBe(17);
    expect(ageOn("2008-12-15", new Date("2026-12-15T00:00:00Z"))).toBe(18);
  });
});

describe("config", () => {
  const source = () => {
    const calls = { version: 0, load: 0 };
    return { calls, version: async () => (calls.version++, 1), loadAll: async () => (calls.load++, { a: 1 }) };
  };
  it("loads once for all the keys a request reads, and keeps it for the next request", async () => {
    const s = source();
    const store = new ConfigStore();
    const cache = new ConfigCache(s, store);
    expect(await Promise.all([cache.get("a", 0), cache.get("b", 2), cache.get("a", 0)])).toEqual([1, 2, 1]);
    expect(await new ConfigCache(s, store).get("a", 0)).toBe(1);
    expect(s.calls).toEqual({ version: 1, load: 1 });
    cache.invalidate();
    await cache.get("a", 0);
    expect(s.calls.load).toBe(2);
  });
  it("a failed load is tried again", async () => {
    const s = source();
    let fail = true;
    const cache = new ConfigCache({ ...s, loadAll: async () => (fail ? Promise.reject(new Error("d1")) : { a: 1 }) });
    await expect(cache.get("a", 0)).rejects.toThrow("d1");
    fail = false;
    expect(await cache.get("a", 0)).toBe(1);
  });
});
