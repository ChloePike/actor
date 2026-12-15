import { describe, expect, it } from "vitest";
import { cloudflarePurge, PURGE_MAX_URLS } from "./edge-cache.ts";

function recorder(answer: () => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer();
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

describe("cloudflarePurge", () => {
  it("purges by URL in calls of at most the API limit", async () => {
    const r = recorder(() => Response.json({ success: true, errors: [] }));
    const urls = Array.from({ length: PURGE_MAX_URLS + 1 }, (_, i) => `https://media.test/u/a/${i}.jpg`);
    await cloudflarePurge({ token: "tok", zoneId: "zone" }, r.fetcher).purge(urls);
    expect(r.calls.map((c) => c.url)).toEqual(["https://api.cloudflare.com/client/v4/zones/zone/purge_cache", "https://api.cloudflare.com/client/v4/zones/zone/purge_cache"]);
    expect(r.calls[0]!.init.headers).toMatchObject({ authorization: "Bearer tok" });
    expect(JSON.parse(r.calls[0]!.init.body as string).files).toHaveLength(PURGE_MAX_URLS);
    expect(JSON.parse(r.calls[1]!.init.body as string)).toEqual({ files: [urls[PURGE_MAX_URLS]] });
  });

  it("throws when Cloudflare refuses, so the queue retries", async () => {
    const limited = recorder(() => Response.json({ success: false, errors: [{ code: 1134, message: "rate limited" }] }, { status: 429 }));
    await expect(cloudflarePurge({ token: "t", zoneId: "z" }, limited.fetcher).purge(["https://media.test/x"])).rejects.toThrow(/429: 1134 rate limited/);
    const refused = recorder(() => Response.json({ success: false, errors: [] }));
    await expect(cloudflarePurge({ token: "t", zoneId: "z" }, refused.fetcher).purge(["https://media.test/x"])).rejects.toThrow();
  });
});
