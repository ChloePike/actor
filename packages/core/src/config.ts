/**
 * Admin-tunable config stored in D1 (core.config) and cached per isolate.
 * Immediate effect: an admin write bumps the version and broadcasts ConfigChanged so clients refetch;
 * server caches revalidate after a short TTL (15 s) by reading a single version row.
 */
export interface ConfigSource {
  version(): Promise<number>;
  loadAll(): Promise<Record<string, unknown>>;
}

/** What an isolate keeps between requests */
export class ConfigStore {
  data: Record<string, unknown> | null = null;
  version = -1;
  checkedAt = 0;
}

/**
 * One per request over the isolate's store: the keys a request reads at once share one load. The load is not shared
 * between requests, because a Worker request must not wait on another one's I/O.
 */
export class ConfigCache {
  private loading: Promise<void> | null = null;
  constructor(private readonly source: ConfigSource, private readonly store = new ConfigStore(), private readonly ttlMs = 15_000) {}

  async get<T>(key: string, fallback: T): Promise<T> {
    if (!this.store.data || Date.now() - this.store.checkedAt > this.ttlMs) {
      this.loading ??= this.load().finally(() => (this.loading = null));
      await this.loading;
    }
    return (this.store.data?.[key] as T | undefined) ?? fallback;
  }

  invalidate(): void {
    this.store.data = null;
  }

  private async load(): Promise<void> {
    const { store } = this;
    // Set first: while this request checks the version, others go on with the data there is
    store.checkedAt = Date.now();
    const version = await this.source.version();
    if (store.data && version === store.version) return;
    store.data = await this.source.loadAll();
    store.version = version;
  }
}
