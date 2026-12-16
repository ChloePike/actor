import type { PublicCache } from "./ports.ts";

/** KV serves a key from the colo's own cache this long after a read; it is also the minimum KV allows */
export const PUBLIC_CACHE_READ_TTL = 60;

/**
 * Workers KV adapter for the public snapshot store. Reads go through KV's tiered cache (`cacheTtl`), so a worldwide
 * audience shares hits; a changed or deleted key shows up everywhere within the read TTL plus KV's propagation time
 * (up to about a minute). Only jobs write: a read miss never writes.
 */
export function kvPublicCache(kv: KVNamespace): PublicCache {
  return {
    get: <T>(key: string) => kv.get<T>(key, { type: "json", cacheTtl: PUBLIC_CACHE_READ_TTL }),
    put: (key, value, ttlSec) => kv.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, ttlSec) }),
    delete: (key) => kv.delete(key),
  };
}
