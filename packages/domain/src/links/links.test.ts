import { extractUrls, linkHref, linkSpans, normalizeUrl } from "@app/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import * as posts from "../posts/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { adminList, domainOf, lookup, newCode, setBlocked, setDomainBlocked, shorten, urlHash } from "./index.ts";

const NOW = 1_800_000_000_000;
const OWN = ["app.example.com", "media.example.com"];

describe("normalizeUrl", () => {
  it("keeps http and https only, with no credentials", () => {
    expect(normalizeUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeUrl("data:text/html;base64,AAAA")).toBeNull();
    expect(normalizeUrl("ftp://example.com/a")).toBeNull();
    expect(normalizeUrl("//evil.example.com")).toBeNull();
    expect(normalizeUrl("https://app.example.com@evil.example.org/")).toBeNull();
    expect(normalizeUrl("https://user:pw@example.com/")).toBeNull();
  });
  it("normalizes the host, the port and a bare www", () => {
    expect(normalizeUrl("HTTPS://Example.COM:443/a?b=1#c")).toBe("https://example.com/a?b=1#c");
    expect(normalizeUrl("www.example.com")).toBe("https://www.example.com/");
    expect(normalizeUrl("https://example.com./x")).toBe("https://example.com/x");
  });
  it("needs a dotted host and caps the length", () => {
    expect(normalizeUrl("http://localhost/")).toBeNull();
    expect(normalizeUrl(`https://example.com/${"a".repeat(2100)}`)).toBeNull();
  });
});

describe("linkSpans", () => {
  it("trims sentence punctuation but keeps a bracket the URL opened", () => {
    const text = "see https://example.com/a_(b), and (https://example.org/x).";
    expect(linkSpans(text).map((s) => text.slice(s.start, s.end))).toEqual(["https://example.com/a_(b)", "https://example.org/x"]);
  });
  it("stops at CJK text and skips what does not normalize", () => {
    const text = "look https://example.com/a\u4e2d\u6587 and javascript:alert(1) and http://localhost/";
    expect(extractUrls(text)).toEqual(["https://example.com/a"]);
  });
  it("falls back to the redirect when no short URL is known", () => {
    expect(linkHref("https://example.com/?a=1&b=2")).toBe("/l?u=https%3A%2F%2Fexample.com%2F%3Fa%3D1%26b%3D2");
    expect(linkHref("https://example.com/", { "https://example.com/": "/l/Ab12Cd3" })).toBe("/l/Ab12Cd3");
  });
});

describe("short links", () => {
  let env: TestEnv;
  const ctx = (): Ctx => ({ ...testCtx(env, null, NOW), ownHosts: OWN });

  beforeEach(() => {
    env = testEnv();
  });

  it("makes random base62 codes", () => {
    const codes = new Set(Array.from({ length: 50 }, newCode));
    expect(codes.size).toBe(50);
    for (const c of codes) expect(c).toMatch(/^[0-9A-Za-z]{7}$/);
  });

  it("falls back and queues a job when a link has no code, then maps it once shortened", async () => {
    const text = "read https://example.com/a and https://app.example.com/p/1";
    const miss = await lookup(ctx(), [{ text, by: "u1" }]);
    expect(miss(text)).toBeUndefined();
    // Our own origin is never queued
    expect(env.jobs).toEqual([{ type: "links.shorten", urls: ["https://example.com/a"], creatorId: "u1" }]);

    expect(await shorten(ctx(), ["https://example.com/a", "https://app.example.com/p/1", "javascript:alert(1)"], "u1", OWN)).toBe(1);
    const hit = await lookup(ctx(), [{ text, by: "u1" }]);
    const map = hit(text)!;
    expect(Object.keys(map)).toEqual(["https://example.com/a"]);
    expect(map["https://example.com/a"]).toMatch(/^\/l\/[0-9A-Za-z]{7}$/);
    expect(env.jobs).toHaveLength(1);
  });

  it("writes a new code to the public cache, and a block updates it", async () => {
    const store = new Map<string, unknown>();
    const c: Ctx = { ...ctx(), publicCache: { get: async (k) => (store.get(k) as never) ?? null, put: async (k, v) => void store.set(k, v), delete: async (k) => void store.delete(k) } };
    await shorten(c, ["https://example.com/a"], "u1", OWN);
    const code = (env.content.prepare("SELECT code FROM short_links").get() as { code: string }).code;
    expect(store.get(`v1:link:${code}`)).toEqual({ u: "https://example.com/a", b: 0 });
    await setBlocked(c, code, true);
    expect(store.get(`v1:link:${code}`)).toEqual({ u: "https://example.com/a", b: 1 });
  });

  it("reuses the code of a URL, however often it is shortened", async () => {
    await shorten(ctx(), ["https://example.com/a"], "u1", OWN);
    expect(await shorten(ctx(), ["https://example.com/a"], "u2", OWN)).toBe(0);
    const rows = env.content.prepare("SELECT code, creator_id, host, url_hash FROM short_links").all() as Array<{ code: string; creator_id: string; host: string; url_hash: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ creator_id: "u1", host: "example.com", url_hash: await urlHash("https://example.com/a") });
  });

  it("attaches the map to a hydrated post and keeps the stored text", async () => {
    env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, status, created_at, updated_at) VALUES ('a', 'human', 'ann', 'Ann', 'active', 0, 0)").run();
    env.content.prepare("INSERT INTO posts (id, author_id, text, created_at, updated_at) VALUES ('p1', 'a', 'go https://example.com/a now', 0, 0)").run();
    const c = { ...ctx(), realtime: { bumpCounter: async () => {} } as unknown as Ctx["realtime"] };
    const [first] = await posts.hydrate(c, ["p1"], { direct: true });
    expect(first!.links).toBeUndefined();
    expect(env.jobs.some((j) => j.type === "links.shorten")).toBe(true);
    await shorten(c, ["https://example.com/a"], "a", OWN);
    const [second] = await posts.hydrate(c, ["p1"], { direct: true });
    expect(second!.text).toBe("go https://example.com/a now");
    expect(second!.links?.["https://example.com/a"]).toMatch(/^\/l\//);
  });

  describe("console", () => {
    beforeEach(async () => {
      await shorten(ctx(), ["https://example.com/a", "https://shop.example.com/b", "https://other.org/c"], "u1", OWN);
      const set = env.content.prepare("UPDATE short_links SET clicks = ?, created_at = ? WHERE url = ?");
      set.run(5, 1, "https://example.com/a");
      set.run(9, 3, "https://shop.example.com/b");
      set.run(1, 2, "https://other.org/c");
    });

    const urls = (page: { items: Array<{ url: string }> }) => page.items.map((l) => l.url);

    it("lists top clicked and recent with cursors", async () => {
      const top = await adminList(ctx(), { sort: "clicks", q: "" }, 2);
      expect(urls(top)).toEqual(["https://shop.example.com/b", "https://example.com/a"]);
      expect(urls(await adminList(ctx(), { sort: "clicks", q: "", cursor: top.next! }, 2))).toEqual(["https://other.org/c"]);
      expect(urls(await adminList(ctx(), { sort: "recent", q: "" }, 5))).toEqual(["https://shop.example.com/b", "https://other.org/c", "https://example.com/a"]);
    });

    it("searches by domain prefix and by code", async () => {
      expect(urls(await adminList(ctx(), { sort: "clicks", q: "shop.example" }, 10))).toEqual(["https://shop.example.com/b"]);
      expect(urls(await adminList(ctx(), { sort: "clicks", q: "https://other.org/zzz" }, 10))).toEqual(["https://other.org/c"]);
      const code = (env.content.prepare("SELECT code FROM short_links WHERE host = 'example.com'").get() as { code: string }).code;
      expect(urls(await adminList(ctx(), { sort: "clicks", q: code }, 10))).toEqual(["https://example.com/a"]);
    });

    it("blocks and unblocks a link", async () => {
      const code = (env.content.prepare("SELECT code FROM short_links WHERE host = 'other.org'").get() as { code: string }).code;
      expect((await setBlocked(ctx(), code, true)).blockedAt).toBe(NOW);
      expect(urls(await adminList(ctx(), { sort: "blocked", q: "" }, 10))).toEqual(["https://other.org/c"]);
      expect((await setBlocked(ctx(), code, false)).blockedAt).toBeNull();
      await expect(setBlocked(ctx(), "nope", true)).rejects.toThrow();
    });

    it("adds a domain to antispam.text.domains and marks its links", async () => {
      expect(domainOf("https://www.Example.com/path?x=1")).toBe("example.com");
      expect(domainOf("not a host")).toBeNull();
      const out = await setDomainBlocked(ctx(), "https://www.Example.com/path", true, "staff");
      expect(out.domains).toContain("example.com");
      env.config["antispam.text"] = JSON.parse((env.core.prepare("SELECT value FROM config WHERE key = 'antispam.text'").get() as { value: string }).value);
      const page = await adminList(ctx(), { sort: "clicks", q: "" }, 10);
      expect(page.items.filter((l) => l.domainBlocked).map((l) => l.host).sort()).toEqual(["example.com", "shop.example.com"]);
      expect((await setDomainBlocked(ctx(), "example.com", false, "staff")).domains).not.toContain("example.com");
      await expect(setDomainBlocked(ctx(), "javascript:alert(1)", true, "staff")).rejects.toThrow();
    });
  });
});
