import { describe, expect, it } from "vitest";
import { photonGeocoder } from "./geo.ts";

describe("photon geocoder", () => {
  it("maps features to places and sends a generic user agent", async () => {
    const seen: Array<{ url: string; ua: string | null }> = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), ua: new Headers(init.headers).get("user-agent") });
      return Response.json({
        features: [
          { geometry: { coordinates: [13.38, 52.51] }, properties: { osm_type: "R", osm_id: 62422, name: "Berlin", state: "Berlin", country: "Germany" } },
          { geometry: { coordinates: [2.35, 48.85] }, properties: { osm_type: "W", osm_id: 5, street: "Rue de Rivoli", housenumber: "1", city: "Paris", country: "France" } },
          { geometry: { coordinates: [0, 0] }, properties: { osm_type: "N" } },
        ],
      });
    }) as unknown as typeof fetch;
    const places = await photonGeocoder(fetcher).search("berlin", { lang: "en-US", limit: 5 });
    expect(places).toEqual([
      { id: "R62422", name: "Berlin", detail: "Germany", lat: 52.51, lng: 13.38 },
      { id: "W5", name: "Rue de Rivoli 1", detail: "Paris, France", lat: 48.85, lng: 2.35 },
    ]);
    expect(seen[0]!.url).toContain("lang=en");
    expect(seen[0]!.ua).toBe("geocoder-client/1.0");
    await photonGeocoder(fetcher).search("x y", { lang: "zh-CN", limit: 5 });
    expect(seen[1]!.url).not.toContain("lang=");
  });

  it("fails on an error status", async () => {
    const fetcher = (async () => new Response("", { status: 429 })) as unknown as typeof fetch;
    await expect(photonGeocoder(fetcher).search("berlin", { lang: "en", limit: 5 })).rejects.toThrow("photon 429");
  });
});
