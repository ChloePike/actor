import type { EventLog, VectorIndex } from "./ports.ts";

/** The part of a Vectorize binding used here (the generated binding type differs between index versions). */
interface VectorizeBinding {
  query(vector: number[], options: VectorizeQueryOptions): Promise<VectorizeMatches>;
  getByIds(ids: string[]): Promise<VectorizeVector[]>;
  upsert(vectors: VectorizeVector[]): Promise<unknown>;
  deleteByIds(ids: string[]): Promise<unknown>;
}

/** VectorIndex over a Vectorize binding; undefined when the binding is absent (local dev without the index). */
export function vectorizeIndex(binding: VectorizeBinding | undefined): VectorIndex | undefined {
  if (!binding) return undefined;
  return {
    async query(vector, opts) {
      const r = await binding.query(vector, { topK: opts.topK, filter: opts.filter as VectorizeVectorMetadataFilter | undefined, returnValues: false, returnMetadata: "none" });
      return r.matches.map((m) => ({ id: m.id, score: m.score }));
    },
    async getByIds(ids) {
      if (!ids.length) return [];
      const rows = await binding.getByIds(ids);
      return rows.map((v) => ({ id: v.id, values: Array.from(v.values as ArrayLike<number>) }));
    },
    async upsert(vectors) {
      if (vectors.length) await binding.upsert(vectors);
    },
    async deleteByIds(ids) {
      if (ids.length) await binding.deleteByIds(ids);
    },
  };
}

/** EventLog over an Analytics Engine dataset; undefined when unbound. */
export function analyticsEventLog(dataset: AnalyticsEngineDataset | undefined): EventLog | undefined {
  if (!dataset) return undefined;
  return { write: (p) => dataset.writeDataPoint({ indexes: [p.index], blobs: p.blobs, doubles: p.doubles }) };
}
