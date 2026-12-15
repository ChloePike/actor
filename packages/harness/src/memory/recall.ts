import type { ModelProvider } from "@app/model";
import { config } from "../config";
import { addDays } from "../time";
import type { Memory } from "../types";
import { recallPool } from "./pool";
import { coreNotes, recall } from "./select";
import { within, type VectorStore } from "./vectors";

/**
 * A relationship's notes for a prompt: the core (memory/select.ts) and, outside it, the older notes `query` brings
 * back. `query` may be several lines (their texts of this sitting): each is looked up on its own and a note scores its
 * best match, so a line from earlier doesn't drown out the one just sent. The notes nearest by meaning come first,
 * then those sharing words with `words` (the embedding misses a rare name the words catch), up to `k.vectors`. Past
 * `config.memory.vectorTimeoutMs`, on any failure, or with no vector store bound, the shared-words recall alone
 * stands. With `k.today`, notes about something in the next `config.memory.upcomingDays` come too, whatever the cue.
 * `k.faded`: a faded note comes back only above that cosine (memory/pool.ts).
 */
export function noteRecall(model: ModelProvider, store: VectorStore | null, userId: string, query: string | string[], words = [query].flat().join("\n")) {
  const lines = [query].flat().filter((l) => l.trim());
  let vectors: Promise<number[][]> | undefined;
  return async (notes: Memory[], scopes: string[], k: { words: number; vectors: number; faded?: number; today?: string }): Promise<{ core: Memory[]; recalled: Memory[] }> => {
    const core = coreNotes(notes);
    const inCore = new Set(core.map((m) => m.id));
    const rest = notes.filter((m) => !inCore.has(m.id));
    const byWords = recall(rest, words, k.words);
    const withUpcoming = (found: Memory[]) => {
      if (!k.today) return { core, recalled: found };
      const end = addDays(k.today, config.memory.upcomingDays);
      const have = new Set(found.map((m) => m.id));
      return { core, recalled: [...found, ...rest.filter((m) => m.eventAt && m.eventAt >= k.today! && m.eventAt <= end && !have.has(m.id))] };
    };
    const embed = model.embed?.bind(model);
    if (!store || !embed || !rest.length || !lines.length || !k.vectors) return withUpcoming(byWords);
    const search = (async () => {
      vectors ??= embed(lines, "memory");
      // A few more than k, since some hits are core notes and are left out.
      const top = k.vectors + Math.min(core.length, config.memory.vectorCoreSlack);
      const each = await Promise.all((await vectors).map((v) => store.query(v, { user: userId, scopes }, top)));
      const best = new Map<string, number>();
      for (const h of each.flat()) best.set(h.id, Math.max(h.score, best.get(h.id) ?? -1));
      return [...best].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
    })();
    const hits = await within(search.catch(() => null), config.memory.vectorTimeoutMs);
    if (!hits) return withUpcoming(byWords);
    const near = recallPool(
      hits.filter((h) => h.score >= config.memory.vectorMinScore && !inCore.has(h.id)),
      rest,
      { cap: k.vectors, fadedMinScore: k.faded ?? -Infinity },
    );
    const worded = new Set(byWords.map((m) => m.id));
    return withUpcoming([...near.filter((m) => !worded.has(m.id)).slice(0, Math.max(0, k.vectors - byWords.length)), ...byWords]);
  };
}
