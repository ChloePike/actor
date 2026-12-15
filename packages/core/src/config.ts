/**
 * Admin-tunable config stored in D1 (core.config) and cached per isolate.
 * Immediate effect: an admin write bumps the version and broadcasts ConfigChanged so clients refetch;
 * server caches revalidate after a short TTL (15 s) by reading a single version row.
 */
export interface ConfigSource {
  version(): Promise<number>;
  loadAll(): Promise<Record<string, unknown>>;
}

export class ConfigCache {
  private data: Record<string, unknown> | null = null;
  private ver = -1;
  private checkedAt = 0;
  constructor(private readonly source: ConfigSource, private readonly ttlMs = 15_000) {}

  async get<T>(key: string, fallback: T): Promise<T> {
    const now = Date.now();
    if (!this.data || now - this.checkedAt > this.ttlMs) {
      this.checkedAt = now;
      const v = await this.source.version();
      if (v !== this.ver || !this.data) {
        this.data = await this.source.loadAll();
        this.ver = v;
      }
    }
    return (this.data[key] as T | undefined) ?? fallback;
  }

  invalidate(): void {
    this.data = null;
  }
}
