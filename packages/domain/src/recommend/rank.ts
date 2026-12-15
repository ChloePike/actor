import type { ListItem, Source } from "./state.ts";

/** Hand-tuned weights (admin config `recommend.weights`); every feature below is scaled to 0..1 first. */
export interface Weights {
  /** Cosine similarity to the viewer's interest vector */
  similarity: number;
  /** Decayed affinity to the author (likes, replies, revisits, follows), saturating */
  affinity: number;
  /** The viewer follows the author */
  follow: number;
  /** Halves every `freshness_half_life_hours` */
  freshness: number;
  /** Interactions per view, not watch time, so cheap attention-grabbers do not win on views alone */
  engagement: number;
  /** Position in the global trending list */
  trending: number;
  /** The author's tier has priority placement (Blue) */
  priority: number;
  /** The item's language matches the viewer's locale */
  language: number;
  /** Flat bonus for the exploration picks, so a few unrelated items reach the list */
  explore: number;
  /** Flat bonus for posts from the creator recommendation pool (creator-program members) */
  creator: number;
  /** Flat bonus for posts in a topic the viewer follows */
  topic: number;
  /** Subtracted, times the similarity to what the viewer marked "not interested" */
  avoid: number;
  /** Subtracted for a Character's post when the viewer asked for fewer of them (Settings > Content) */
  character: number;
}

export interface Candidate {
  id: string;
  authorId: string;
  createdAt: number;
  sources: Set<Source>;
  similarity: number;
  /** Cosine similarity to the viewer's "not interested" vector; 0 unless close enough to count */
  avoid: number;
  /** 0..1, 1 = top of trending */
  trending: number;
  /** Interactions per view (raw ratio) */
  engagement: number;
  followed: boolean;
  affinity: number;
  priority: boolean;
  languageMatch: boolean;
  /** A Character's post for a viewer who prefers people */
  lessCharacter?: boolean;
}

export interface RankOptions {
  weights: Weights;
  now: number;
  freshnessHalfLifeMs: number;
  /** Each further item from an author already in the list is multiplied by this (0..1) */
  authorPenalty: number;
  maxPerAuthor: number;
  size: number;
}

const SOURCE_ORDER: Source[] = ["vector", "follow", "affinity", "topic", "creator", "trending", "explore"];

export function score(c: Candidate, o: Pick<RankOptions, "weights" | "now" | "freshnessHalfLifeMs">): number {
  const w = o.weights;
  const age = Math.max(0, o.now - c.createdAt);
  // Saturates both ways: an author the viewer said "not interested" to sits below zero.
  const affinity = c.affinity >= 0 ? c.affinity / (c.affinity + 1) : c.affinity / (1 - c.affinity);
  return (
    w.similarity * Math.max(0, c.similarity) -
    w.avoid * Math.max(0, c.avoid) +
    w.affinity * affinity +
    w.follow * (c.followed ? 1 : 0) +
    w.freshness * Math.pow(2, -age / Math.max(1, o.freshnessHalfLifeMs)) +
    w.engagement * (c.engagement / (c.engagement + 1)) +
    w.trending * c.trending +
    w.priority * (c.priority ? 1 : 0) +
    w.language * (c.languageMatch ? 1 : 0) +
    w.explore * (c.sources.has("explore") ? 1 : 0) +
    w.creator * (c.sources.has("creator") ? 1 : 0) +
    w.topic * (c.sources.has("topic") ? 1 : 0) -
    w.character * (c.lessCharacter ? 1 : 0)
  );
}

/**
 * Score, then fill the list greedily: each pick lowers the remaining items of the same author by authorPenalty, and
 * no author gets more than maxPerAuthor slots. Ties keep the newer item first.
 */
export function rank(cands: Candidate[], o: RankOptions): ListItem[] {
  const pool = cands
    .map((c) => ({ c, base: score(c, o) }))
    .sort((x, y) => y.base - x.base || (x.c.id < y.c.id ? 1 : -1));
  const perAuthor = new Map<string, number>();
  const out: ListItem[] = [];
  const taken = new Set<number>();
  while (out.length < o.size) {
    let best = -1;
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      if (taken.has(i)) continue;
      const n = perAuthor.get(pool[i]!.c.authorId) ?? 0;
      if (n >= o.maxPerAuthor) continue;
      const s = pool[i]!.base * Math.pow(o.authorPenalty, n);
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
      // The pool is sorted by base score and penalties only lower it, so nothing further down can win.
      if (n === 0) break;
    }
    if (best < 0) break;
    taken.add(best);
    const { c } = pool[best]!;
    perAuthor.set(c.authorId, (perAuthor.get(c.authorId) ?? 0) + 1);
    out.push({ id: c.id, a: c.authorId, s: Math.round(bestScore * 1000) / 1000, src: SOURCE_ORDER.find((s) => c.sources.has(s)) ?? "trending" });
  }
  return out;
}

/** Promoted items go into fixed slots (every `every` items, from the `every`th on); they never compete in rank(). */
export function withPromoted(list: ListItem[], promoted: ListItem[], every: number): ListItem[] {
  if (every <= 0 || !promoted.length) return list;
  const out: ListItem[] = [];
  let p = 0;
  for (const item of list) {
    if (p < promoted.length && out.length % every === every - 1) out.push(promoted[p++]!);
    out.push(item);
  }
  return out;
}
