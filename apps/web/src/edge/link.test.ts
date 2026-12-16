import { describe, expect, it } from "vitest";
import { serveLink, type LinkEnv } from "./link.ts";

function fakeCache(): Cache {
  const store = new Map<string, Response>();
  return {
    match: async (req: Request) => store.get(req.url)?.clone(),
    put: async (req: Request, res: Response) => void store.set(req.url, res),
  } as unknown as Cache;
}

interface Setup {
  links?: Record<string, { url: string; blocked_at: number | null }>;
  config?: Record<string, unknown>;
  kv?: Record<string, unknown>;
}

function setup({ links = {}, config = {}, kv }: Setup = {}) {
  const bumps: Array<[string, string, number]> = [];
  const reads = { code: 0 };
  const env = {
    PUBLIC_CACHE: kv ? { get: async (key: string) => kv[key] ?? null } : undefined,
    SITE_NAME: "Social",
    MEDIA_ORIGIN: "https://media.example.com",
    DB_CORE: { withSession: () => ({ prepare: () => ({ all: async () => ({ results: Object.entries(config).map(([key, v]) => ({ key, value: JSON.stringify(v) })) }) }) }) },
    DB_CONTENT: {
      withSession: () => ({
        prepare: () => ({
          bind: (code: string) => ({
            first: async () => {
              reads.code++;
              return links[code] ?? null;
            },
          }),
        }),
      }),
    },
    COUNTERS: { getByName: () => ({ bump: async (key: string, field: string, n: number) => void bumps.push([key, field, n]) }) },
  } as unknown as LinkEnv;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as unknown as ExecutionContext;
  const get = async (path: string, init?: RequestInit, cache = fakeCache()) => {
    const res = await serveLink(new Request(`https://app.example.com${path}`, init), env, ctx, cache);
    await Promise.all(pending.splice(0));
    return res;
  };
  return { get, bumps, reads, cache: fakeCache };
}

const LINKS = { Ab12Cd3: { url: "https://example.com/a?x=1", blocked_at: null }, Blk0001: { url: "https://example.com/b", blocked_at: 5 }, Spam001: { url: "https://shop.spam.test/x", blocked_at: null } };

describe("/l/<code>", () => {
  it("redirects with 302 and counts the click through the counter", async () => {
    const s = setup({ links: LINKS });
    const res = await s.get("/l/Ab12Cd3");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://example.com/a?x=1");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(s.bumps).toEqual([["l:Ab12Cd3", "views", 1]]);
  });

  it("answers from the cache after the first lookup and does not count HEAD", async () => {
    const s = setup({ links: LINKS });
    const cache = fakeCache();
    await s.get("/l/Ab12Cd3", undefined, cache);
    await s.get("/l/Ab12Cd3", undefined, cache);
    const head = await s.get("/l/Ab12Cd3", { method: "HEAD" }, cache);
    expect(head.status).toBe(302);
    expect(s.reads.code).toBe(1);
    expect(s.bumps).toHaveLength(2);
  });

  it("shows the blocked page for a blocked link and for a listed domain, without counting", async () => {
    const s = setup({ links: LINKS, config: { "antispam.text": { domains: ["spam.test"] } } });
    for (const code of ["Blk0001", "Spam001"]) {
      const res = await s.get(`/l/${code}`, { headers: { "accept-language": "en" } });
      expect(res.status).toBe(403);
      expect(res.headers.get("location")).toBeNull();
      expect(await res.text()).toContain("This link was blocked");
    }
    expect(s.bumps).toEqual([]);
  });

  it("shows the leaving page with the domain when links.interstitial is on", async () => {
    const s = setup({ links: LINKS, config: { "links.interstitial": true } });
    const res = await s.get("/l/Ab12Cd3", { headers: { "accept-language": "en-US" } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("You are leaving Social");
    expect(html).toContain("Continue to example.com");
    expect(html).toContain('href="https://example.com/a?x=1"');
  });

  it("serves the 404 page for an unknown or malformed code", async () => {
    const s = setup({ links: LINKS });
    expect((await s.get("/l/Nope123")).status).toBe(404);
    expect((await s.get("/l/x")).status).toBe(404);
    expect((await s.get("/l/Ab12Cd3/../../etc")).status).toBe(404);
  });

  it("refuses a stored target that is not http(s)", async () => {
    const s = setup({ links: { Evil001: { url: "javascript:alert(1)", blocked_at: null } } });
    expect((await s.get("/l/Evil001")).status).toBe(404);
  });
});

describe("public cache", () => {
  it("answers from KV without touching D1, and honors its blocked flag", async () => {
    const s = setup({ kv: { "v1:link:Kv00001": { u: "https://example.com/kv", b: 0 }, "v1:link:Kv00002": { u: "https://example.com/kv2", b: 1 } } });
    const ok = await s.get("/l/Kv00001");
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe("https://example.com/kv");
    expect((await s.get("/l/Kv00002")).status).toBe(403);
    expect(s.reads.code).toBe(0);
  });

  it("falls back to D1 when KV has no entry", async () => {
    const s = setup({ links: LINKS, kv: {} });
    expect((await s.get("/l/Ab12Cd3")).status).toBe(302);
    expect(s.reads.code).toBe(1);
  });
});

describe("/l?u=", () => {
  it("never redirects a typed address by itself: it asks first", async () => {
    const s = setup();
    const res = await s.get(`/l?u=${encodeURIComponent("https://example.com/p")}`, { headers: { "accept-language": "en" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.text()).toContain("Continue to example.com");
  });

  it("rejects other schemes and a userinfo trick", async () => {
    const s = setup();
    for (const u of ["javascript:alert(1)", "https://app.example.com@evil.example.org/", "//evil.example.org", ""]) {
      expect((await s.get(`/l?u=${encodeURIComponent(u)}`)).status).toBe(404);
    }
  });

  it("checks the blocked domain list too", async () => {
    const s = setup({ config: { "antispam.text": { domains: ["example.com"] } } });
    expect((await s.get(`/l?u=${encodeURIComponent("https://www.example.com/")}`)).status).toBe(403);
  });

  it("passes our own pages through", async () => {
    const s = setup();
    const res = await s.get(`/l?u=${encodeURIComponent("https://app.example.com/p/1")}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://app.example.com/p/1");
  });
});

it("rejects other methods", async () => {
  expect((await setup().get("/l/Ab12Cd3", { method: "POST" })).status).toBe(405);
});
