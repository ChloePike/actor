import type { GeoPlace, Geocoder } from "./ports.ts";

export const PHOTON_API = "https://photon.komoot.io/api/";
/** Photon's public instance labels places in these languages; any other gets the local names */
const PHOTON_LANGS = new Set(["en", "de", "fr"]);

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: { osm_type?: string; osm_id?: number; name?: string; street?: string; housenumber?: string; city?: string; district?: string; state?: string; country?: string };
}

/**
 * Photon (komoot's OpenStreetMap search). Ids are OSM element ids ("N123", "W45", "R6"). Requests carry a generic
 * User-Agent: nothing about the platform or the person searching leaves with them.
 */
export function photonGeocoder(fetcher: typeof fetch = fetch, base = PHOTON_API): Geocoder {
  return {
    async search(query, opts) {
      const url = new URL(base);
      url.searchParams.set("q", query);
      url.searchParams.set("limit", String(opts.limit));
      const lang = opts.lang.slice(0, 2).toLowerCase();
      if (PHOTON_LANGS.has(lang)) url.searchParams.set("lang", lang);
      const res = await fetcher(url, { headers: { accept: "application/json", "user-agent": "geocoder-client/1.0" } });
      if (!res.ok) throw new Error(`photon ${res.status}`);
      const body = (await res.json()) as { features?: PhotonFeature[] };
      const out: GeoPlace[] = [];
      for (const f of body.features ?? []) {
        const p = f.properties ?? {};
        const [lng, lat] = f.geometry?.coordinates ?? [];
        const name = p.name ?? (p.street ? [p.street, p.housenumber].filter(Boolean).join(" ") : "");
        if (!p.osm_type || p.osm_id === undefined || !name || typeof lat !== "number" || typeof lng !== "number") continue;
        const detail = [...new Set([p.district, p.city, p.state, p.country].filter((x): x is string => !!x && x !== name))].join(", ");
        out.push({ id: `${p.osm_type}${p.osm_id}`, name: name.slice(0, 60), detail: detail.slice(0, 120), lat, lng });
      }
      return out;
    },
  };
}
