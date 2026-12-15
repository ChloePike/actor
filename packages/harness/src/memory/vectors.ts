
// Recall by meaning: the notes outside the core whose vectors lie nearest the user's latest lines. The store is
// Vectorize in production (apps/jobs/src/adapters/vectors.ts) and `LocalVectorStore` in tests.

/** A note's vector. Only ids and the filter fields are stored with it, never the text. */
export interface NoteVector {
  id: string;
  values: number[];
  user: string;
  scope: string;
}

export interface VectorHit {
  id: string;
  score: number;
}

export interface VectorStore {
  upsert(vectors: NoteVector[]): Promise<void>;
  delete(ids: string[]): Promise<void>;
  /** The `k` nearest of one user's vectors in `scopes`, best first. */
  query(values: number[], filter: { user: string; scopes: string[] }, k: number): Promise<VectorHit[]>;
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** An in-process store with Vectorize's filter: tests. */
export class LocalVectorStore implements VectorStore {
  readonly vectors = new Map<string, NoteVector>();

  async upsert(vectors: NoteVector[]): Promise<void> {
    for (const v of vectors) this.vectors.set(v.id, v);
  }

  async delete(ids: string[]): Promise<void> {
    for (const id of ids) this.vectors.delete(id);
  }

  async query(values: number[], filter: { user: string; scopes: string[] }, k: number): Promise<VectorHit[]> {
    return [...this.vectors.values()]
      .filter((v) => v.user === filter.user && filter.scopes.includes(v.scope))
      .map((v) => ({ id: v.id, score: cosine(values, v.values) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

/** `p`, or null once `ms` have passed. The work goes on but nobody waits for it. */
export async function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)));
  try {
    return await Promise.race([p, late]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
