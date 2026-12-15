/**
 * Place search for the composer's location (admin config `geo.provider`; "off" keeps the location a typed label).
 * Answers are cached in content `geo_cache` for CACHE_MS per provider, language and query, and only a cache miss counts
 * against the account's `geo_search` limit, so typing over a popular name costs nothing.
 */
import type { PlaceView } from "@app/contracts";
import type { Geocoder } from "@app/core";
import { batch, one, stmt } from "@app/db";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import { checkRate } from "../moderation/index.ts";

export type GeoProvider = "off" | "photon";

const CACHE_MS = 6 * 3_600_000;
const LIMIT = 6;

export async function provider(ctx: Ctx): Promise<GeoProvider> {
  const p = await ctx.config.get<string>("geo.provider", CONFIG_DEFAULTS["geo.provider"]);
  return p === "photon" ? p : "off";
}

/** `geocoderFor` builds the adapter of the configured provider; with the provider off there are no suggestions. */
export async function search(ctx: Ctx, accountId: string, query: string, lang: string, geocoderFor: (p: Exclude<GeoProvider, "off">) => Geocoder): Promise<PlaceView[]> {
  const p = await provider(ctx);
  if (p === "off") return [];
  const q = query.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  const key = `${p}:${lang.slice(0, 2).toLowerCase()}:${q}`;
  const db = ctx.db.get("content");
  const hit = await one<{ results: string }>(db, "SELECT results FROM geo_cache WHERE key = ? AND expires_at > ?", key, ctx.now);
  if (hit) return JSON.parse(hit.results) as PlaceView[];
  await checkRate(ctx, accountId, "geo_search");
  const places = await geocoderFor(p).search(q, { lang, limit: LIMIT });
  await batch(db, [
    stmt(db, "DELETE FROM geo_cache WHERE key IN (SELECT key FROM geo_cache INDEXED BY geo_cache_expiry WHERE expires_at <= ? LIMIT 20)", ctx.now),
    stmt(db, "INSERT INTO geo_cache (key, results, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET results = excluded.results, expires_at = excluded.expires_at", key, JSON.stringify(places), ctx.now + CACHE_MS),
  ]);
  return places;
}
