import type { Job } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import {
  buildExtractionPrompt,
  buildScrubPrompt,
  buildSummaryPrompt,
  characterCard,
  config,
  coreNotes,
  gistOf,
  mentioning,
  noteLanguage,
  nightPass,
  noteRecall,
  parseExtraction,
  parseScrub,
  parseSummary,
  planMemoryChanges,
  todayFor,
  type CharacterProfile,
  type Memory,
  type VectorStore,
} from "@app/harness";
import type { ModelProvider } from "@app/model";

// D1 side of Character memory (packages/harness memory/). Ported from Emberlit's services/memories.ts and
// services/vectors.ts; group chats, stories and photo descriptions are not part of this product and were left out.

interface NoteRow {
  id: string;
  scope: string;
  text: string;
  source: string;
  subject: Memory["subject"];
  importance: number;
  feeling: string | null;
  event_at: string | null;
  ours: number;
  quiet: number;
  faded: number;
  recalled_count: number;
  merged_from: string | null;
  created_at: number;
  updated_at: number;
}

const toMemory = (r: NoteRow): Memory => ({
  id: r.id,
  scope: r.scope,
  text: r.text,
  source: r.source,
  subject: r.subject,
  importance: r.importance,
  feeling: r.feeling,
  eventAt: r.event_at,
  ours: r.ours,
  quiet: r.quiet,
  faded: r.faded,
  recalledCount: r.recalled_count,
  mergedFrom: r.merged_from ? (JSON.parse(r.merged_from) as string[]) : null,
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
});

/**
 * Every note a person has in these scopes, oldest first. A note the night folded into a gist is left out while the
 * gist stands: the gist says it.
 */
export async function notesFor(db: D1Database, userId: string, scopes: string[]): Promise<Memory[]> {
  const rows = await many<NoteRow>(
    db,
    `SELECT id, scope, text, source, subject, importance, feeling, event_at, ours, quiet, faded, recalled_count, merged_from, created_at, updated_at FROM memories
     WHERE user_id = ? AND scope IN (SELECT value FROM json_each(?))
       AND NOT EXISTS (SELECT 1 FROM memories g, json_each(g.merged_from) j WHERE g.user_id = memories.user_id AND g.merged_from IS NOT NULL AND j.value = memories.id)
     ORDER BY created_at`,
    userId,
    JSON.stringify(scopes),
  );
  return rows.map(toMemory);
}

/**
 * Brings the vectors in line with the notes, from `vector_outbox`: embeds what was written or edited and deletes
 * what was deleted. Runs after each memory job and from the 10-minute cron, the catch-up when one of those failed.
 * Until a vector goes nothing can retrieve it, since a hit counts only for a note that is still there.
 */
export async function syncNoteVectors(db: D1Database, model: ModelProvider, store: VectorStore | null): Promise<void> {
  if (!store || !model.embed) return;
  for (let round = 0; round < config.memory.vectorSyncRounds; round++) {
    const rows = await many<{ rowid: number; memory_id: string; op: string }>(db, "SELECT rowid, memory_id, op FROM vector_outbox ORDER BY rowid LIMIT ?", config.memory.vectorSyncBatch);
    if (!rows.length) return;
    const notes = await many<{ id: string; user_id: string; scope: string; text: string }>(
      db,
      "SELECT id, user_id, scope, text FROM memories WHERE id IN (SELECT value FROM json_each(?))",
      JSON.stringify(rows.filter((r) => r.op === "put").map((r) => r.memory_id)),
    );
    const live = new Set(notes.map((n) => n.id));
    const gone = rows.filter((r) => !live.has(r.memory_id)).map((r) => r.memory_id);
    if (gone.length) await store.delete(gone);
    if (notes.length) {
      const values = await model.embed(notes.map((n) => n.text), "memory");
      await store.upsert(notes.map((n, i) => ({ id: n.id, values: values[i]!, user: n.user_id, scope: n.scope })));
    }
    // A note edited or deleted while this ran has a new outbox row (a new rowid) and is synced next time.
    await run(db, "DELETE FROM vector_outbox WHERE rowid IN (SELECT value FROM json_each(?))", JSON.stringify(rows.map((r) => r.rowid)));
  }
}

/** Deletes the notes a gist (user, id, user) was folded from; nothing for a note that is no gist. */
const GIST_PARTS = "DELETE FROM memories WHERE user_id = ? AND id IN (SELECT value FROM json_each((SELECT merged_from FROM memories WHERE id = ? AND user_id = ?)))";

async function recentlyForgotten(db: D1Database, userId: string, characterId: string, now: number): Promise<string[]> {
  const rows = await many<{ text: string }>(db, "SELECT text FROM forgotten WHERE user_id = ? AND scope IN ('global', ?) AND created_at > ?", userId, characterId, now - config.memory.forgottenDays * 86_400_000);
  return rows.map((f) => f.text);
}

/**
 * Rewrites the relationship summary and story without the forgotten notes. `scope` is the notes' scope: one
 * Character's, or "global" for every Character the person talks to. Throws when the rewrite can't be read, so nothing
 * is deleted as if forgotten while a summary still holds it (the job is retried).
 */
async function forgetInSummaries(db: D1Database, model: ModelProvider, userId: string, userName: string, scope: string, forgotten: string[]): Promise<void> {
  const rels = await many<{ character_id: string; summary: string | null; story: string | null }>(
    db,
    "SELECT character_id, summary, story FROM relationships WHERE user_id = ? AND (? = 'global' OR character_id = ?)",
    userId,
    scope,
    scope,
  );
  for (const r of rels) {
    const sent = mentioning({ ...(r.summary ? { summary: r.summary } : {}), ...(r.story ? { story: r.story } : {}) }, forgotten);
    if (!Object.keys(sent).length) continue;
    const out = await model.complete({ purpose: "memory", json: true, temperature: 0, maxTokens: 1500, messages: buildScrubPrompt(userName, forgotten, sent) });
    const kept = parseScrub(out.text, sent);
    if (!kept) throw new Error("summaries could not be rewritten without a forgotten note");
    await run(
      db,
      "UPDATE relationships SET summary = ?, story = ?, updated_at = ? WHERE user_id = ? AND character_id = ?",
      "summary" in kept ? kept.summary || null : r.summary,
      "story" in kept ? kept.story || null : r.story,
      Date.now(),
      userId,
      r.character_id,
    );
  }
}

/** The person and the Character of a relationship, both active, or null. */
async function pairOf(db: D1Database, userId: string, characterId: string): Promise<{ user: { id: string }; character: CharacterProfile; userName: string } | null> {
  const people = await many<{ id: string; display_name: string; username: string | null; persona: string | null }>(
    db,
    "SELECT a.id, a.display_name, a.username, c.persona FROM accounts a LEFT JOIN characters c ON c.account_id = a.id WHERE a.id IN (?, ?) AND a.status = 'active'",
    userId,
    characterId,
  );
  const user = people.find((p) => p.id === userId);
  const ch = people.find((p) => p.id === characterId);
  if (!user || !ch) return null;
  return { user, character: { id: ch.id, username: ch.username ?? "", displayName: ch.display_name, persona: ch.persona ?? "" }, userName: user.display_name || user.username || "them" };
}

/**
 * Learns from one exchange: the person's messages and the Character's reply. The notes that matter now and the older
 * ones this exchange brings back go to the extractor, never all of them, so the prompt stays the same size however
 * long the relationship runs. Writes go in one batch; the vectors follow.
 */
export async function runMemoryJob(
  db: D1Database,
  model: ModelProvider,
  store: VectorStore | null,
  job: Extract<Job, { type: "memory.extract" }>,
  lines: { userLines: string[]; contextLines: string[]; asksLanguage: string[]; /** The chat window, "Name: text", for the relationship summary */ chat: string[] },
  timeZone: string,
): Promise<void> {
  const pair = await pairOf(db, job.userId, job.characterId);
  if (!pair || !lines.userLines.length) return;
  const { user, character, userName } = pair;
  const scopes = ["global", character.id];
  const k = config.memory.extractionRecalled;
  const { core, recalled } = await noteRecall(model, store, user.id, [...lines.userLines, ...job.replies].join("\n"))(await notesFor(db, user.id, scopes), scopes, { words: k, vectors: k });
  const existing = [...core, ...recalled];
  const now = Date.now();
  // A note deleted a moment ago is no longer among the existing ones, so the lines around it would read as news.
  const deleted = await recentlyForgotten(db, user.id, character.id, now);
  const unsaid = (ls: string[]) => {
    const said = mentioning(Object.fromEntries(ls.map((l, i) => [String(i), l])), deleted);
    return ls.filter((_, i) => !(String(i) in said));
  };
  const out = await model.complete({
    purpose: "memory",
    json: true,
    maxTokens: 600,
    temperature: 0,
    messages: buildExtractionPrompt({
      characterName: character.displayName,
      userName,
      existing,
      userLines: lines.userLines,
      characterLines: unsaid(job.replies),
      contextLines: unsaid(lines.contextLines),
      today: todayFor(new Date(now), timeZone),
      card: characterCard(character),
    }),
  });
  // A "Prefers to chat in ..." note holds every later reply to that language, so it is kept only when the classifier
  // read these lines as asking for that language: not because the Character or its card wrote in it.
  const asked = new Set(lines.asksLanguage);
  const theirs = (text: string) => {
    const named = noteLanguage(text);
    return named === undefined || (!!named && asked.has(named));
  };
  const extracted = planMemoryChanges(parseExtraction(out.text), existing, character.id);
  const plan = { ...extracted, inserts: extracted.inserts.filter((i) => theirs(i.text)), updates: extracted.updates.filter((u) => theirs(u.text)) };
  // "Forget that": out of the summaries too, before the notes go.
  const forgotten = [
    ...existing.filter((m) => plan.deletes.includes(m.id)).map((m) => ({ scope: m.scope === "global" ? "global" : character.id, text: m.text })),
    ...plan.forgets.map((text) => ({ scope: character.id, text })),
  ];
  for (const scope of new Set(forgotten.map((f) => f.scope))) {
    await forgetInSummaries(db, model, user.id, userName, scope, forgotten.filter((f) => f.scope === scope).map((f) => f.text));
  }
  const sources = JSON.stringify(job.messageIds);
  const writes = [
    ...forgotten.map((f) => stmt(db, "INSERT INTO forgotten (user_id, scope, text, created_at) VALUES (?, ?, ?, ?)", user.id, f.scope, f.text, now)),
    ...plan.inserts.map((i) =>
      stmt(
        db,
        "INSERT INTO memories (id, user_id, scope, text, source, subject, importance, feeling, event_at, ours, message_ids, created_at, updated_at) VALUES (?, ?, ?, ?, 'chat', ?, ?, ?, ?, ?, ?, ?, ?)",
        crypto.randomUUID(),
        user.id,
        i.scope,
        i.text,
        i.subject,
        i.importance,
        i.feeling,
        i.eventAt,
        i.ours ? 1 : 0,
        sources,
        now,
        now,
      ),
    ),
    ...plan.updates.map((u) =>
      stmt(
        db,
        `UPDATE memories SET text = ?, event_at = COALESCE(?, event_at), updated_at = ?,
           message_ids = (SELECT json_group_array(value) FROM (SELECT value FROM json_each(COALESCE(message_ids, '[]')) UNION SELECT value FROM json_each(?)))
         WHERE id = ? AND user_id = ?`,
        u.text,
        u.eventAt ?? null,
        now,
        sources,
        u.id,
        user.id,
      ),
    ),
    // A gist goes with the notes it was folded from (deleting one of those deletes the gist: migration core/0014).
    ...plan.deletes.flatMap((id) => [stmt(db, GIST_PARTS, user.id, id, user.id), stmt(db, "DELETE FROM memories WHERE id = ? AND user_id = ?", id, user.id)]),
    ...plan.quiets.map((id) => stmt(db, "UPDATE memories SET quiet = 1 WHERE id = ? AND user_id = ?", id, user.id)),
    // Telling a Character something worth a note is one of the things a relationship grows from (ai.stages). What
    // the Character says about itself is not.
    ...(plan.inserts.some((i) => i.subject === "user") ? [stmt(db, "UPDATE relationships SET stage_warmth = stage_warmth + 1 WHERE user_id = ? AND character_id = ?", user.id, character.id)] : []),
  ];
  if (writes.length) await batch(db, writes);
  await refreshSummary(db, model, { userId: user.id, userName, character, notes: existing, lines: lines.chat, forgotten: [...deleted, ...forgotten.map((f) => f.text)] });
  // So the next reply can recall what was just learned; a failure here is left for the cron.
  await syncNoteVectors(db, model, store).catch((err) => console.warn("vector sync failed", String(err)));
}

/** Counts the notes a reply's plan said it brought up, among the candidates it was offered. */
export async function markRecalled(db: D1Database, userId: string, ids: string[]): Promise<void> {
  if (ids.length) await run(db, "UPDATE memories SET recalled_count = recalled_count + 1, last_recalled_at = ? WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))", Date.now(), userId, JSON.stringify(ids));
}


/**
 * Rewrites the relationship summary once `config.memory.summaryEveryMessages` more messages were exchanged since the
 * last one. A failed or unreadable rewrite keeps the previous summary and is tried again after the next exchange.
 */
async function refreshSummary(
  db: D1Database,
  model: ModelProvider,
  a: { userId: string; userName: string; character: CharacterProfile; notes: Memory[]; lines: string[]; forgotten: string[] },
): Promise<void> {
  const rel = await one<{ summary: string | null; summary_messages: number; stage_messages: number }>(
    db,
    "SELECT summary, summary_messages, stage_messages FROM relationships WHERE user_id = ? AND character_id = ?",
    a.userId,
    a.character.id,
  );
  if (!rel || rel.stage_messages - rel.summary_messages < config.memory.summaryEveryMessages) return;
  const out = await model
    .complete({
      purpose: "memory",
      json: true,
      temperature: 0,
      maxTokens: 400,
      messages: buildSummaryPrompt({ characterName: a.character.displayName, userName: a.userName, card: characterCard(a.character), previous: rel.summary, notes: a.notes, lines: a.lines, forgotten: a.forgotten }),
    })
    .catch(() => null);
  const summary = out && parseSummary(out.text);
  if (!summary) return;
  await run(db, "UPDATE relationships SET summary = ?, summary_messages = ?, updated_at = ? WHERE user_id = ? AND character_id = ?", summary, rel.stage_messages, Date.now(), a.userId, a.character.id);
}

/**
 * Relationships due a night, a page after `after` ([last_user_message_at, user_id, character_id]): the person wrote
 * since `since` and since the last night.
 */
export async function nightPage(db: D1Database, after: [number, string, string], limit: number): Promise<{ user_id: string; character_id: string; last_user_message_at: number }[]> {
  return many(
    db,
    `SELECT user_id, character_id, last_user_message_at FROM relationships
     WHERE (last_user_message_at, user_id, character_id) > (?, ?, ?) AND conversation_id IS NOT NULL AND (night_at IS NULL OR night_at < last_user_message_at)
     ORDER BY last_user_message_at, user_id, character_id LIMIT ?`,
    ...after,
    limit,
  );
}

type NightLine = { senderId: string; text: string; createdAt: number };

/**
 * One relationship's night (packages/harness memory/night.ts): the story rewritten from the chat since the last night
 * and the notes sorted. `night_at` is claimed first, so a second delivery passes the pair by, and given back when the
 * night fails, so the queue's retry runs it. The writes go in one batch.
 */
export async function runNight(
  db: D1Database,
  model: ModelProvider,
  store: VectorStore | null,
  job: Extract<Job, { type: "memory.night" }>,
  readChat: (conversationId: string, limit: number) => Promise<NightLine[]>,
  timeZone: string,
): Promise<void> {
  const rel = await one<{ story: string | null; conversation_id: string | null; night_at: number | null; last_user_message_at: number | null }>(
    db,
    "SELECT story, conversation_id, night_at, last_user_message_at FROM relationships WHERE user_id = ? AND character_id = ?",
    job.userId,
    job.characterId,
  );
  if (!rel?.conversation_id || !rel.last_user_message_at || (rel.night_at ?? 0) >= rel.last_user_message_at) return;
  const pair = await pairOf(db, job.userId, job.characterId);
  if (!pair) return;
  const now = Date.now();
  const claimed = await run(db, "UPDATE relationships SET night_at = ? WHERE user_id = ? AND character_id = ? AND night_at IS ?", now, job.userId, job.characterId, rel.night_at);
  if (!claimed.meta.changes) return;
  try {
    const { user, character, userName } = pair;
    const since = rel.night_at ?? now - config.memory.nightActiveHours * 3_600_000;
    const lines = (await readChat(rel.conversation_id, config.memory.nightMessages))
      .filter((l) => l.createdAt > since && l.createdAt <= now)
      .map((l) => ({ speaker: l.senderId === character.id ? character.displayName : "user", isUser: l.senderId !== character.id, body: l.text, createdAt: new Date(l.createdAt).toISOString() }));
    const notes = coreNotes((await notesFor(db, user.id, ["global", character.id])).filter((m) => !m.quiet));
    const forgotten = await recentlyForgotten(db, user.id, character.id, now);
    const { story, sorted } = await nightPass(model, { characterName: character.displayName, userName, previousStory: rel.story, notes, lines, forgotten, now: new Date(now), timeZone });

    const writes = [
      ...(story ? [stmt(db, "UPDATE relationships SET story = ?, updated_at = ? WHERE user_id = ? AND character_id = ?", story, now, user.id, character.id)] : []),
      ...sorted.merges.flatMap((g) => {
        const gist = gistOf(g.from);
        const refolded = g.from.filter((m) => m.mergedFrom).map((m) => m.id);
        return [
          stmt(
            db,
            "INSERT INTO memories (id, user_id, scope, text, source, subject, importance, recalled_count, event_at, merged_from, created_at, updated_at) VALUES (?, ?, ?, ?, 'chat', 'user', ?, ?, ?, ?, ?, ?)",
            crypto.randomUUID(),
            user.id,
            g.from[0]!.scope,
            g.text,
            gist.importance,
            gist.recalledCount,
            gist.eventAt,
            JSON.stringify(gist.mergedFrom),
            Date.parse(gist.createdAt),
            now,
          ),
          // A gist folded again passes its originals on and goes; it is no original, so no other gist goes with it.
          ...(refolded.length ? [stmt(db, "DELETE FROM memories WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))", user.id, JSON.stringify(refolded))] : []),
        ];
      }),
      ...(sorted.fades.length ? [stmt(db, "UPDATE memories SET faded = 1 WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))", user.id, JSON.stringify(sorted.fades))] : []),
      ...sorted.weighs.map(([id, w]) => stmt(db, "UPDATE memories SET importance = ? WHERE user_id = ? AND id = ?", w, user.id, id)),
    ];
    if (writes.length) await batch(db, writes);
  } catch (err) {
    await run(db, "UPDATE relationships SET night_at = ? WHERE user_id = ? AND character_id = ? AND night_at = ?", rel.night_at, job.userId, job.characterId, now);
    throw err;
  }
  if (store) await syncNoteVectors(db, model, store).catch((err) => console.warn("vector sync failed", String(err)));
}
