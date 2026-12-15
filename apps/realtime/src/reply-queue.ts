// The Character replies a Conversation holds until their time (pending_replies): typing shown, then each text, at
// human pace. Kept apart from the Durable Object so it runs on any SQLite in tests.

/** The part of the Durable Object SQL storage this uses. */
export interface Sql {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}

export interface ReplyStep {
  at: number;
  kind: "typing" | "text";
  text?: string;
}

export const REPLY_QUEUE_SCHEMA =
  "CREATE TABLE IF NOT EXISTS pending_replies (id INTEGER PRIMARY KEY AUTOINCREMENT, character_id TEXT NOT NULL, answers_seq INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '');";

export class ReplyQueue {
  /** `newerHuman(seq)`: a person in the chat wrote after message `seq`. */
  constructor(
    private readonly sql: Sql,
    private readonly newerHuman: (seq: number) => boolean,
  ) {}

  /** Replaces the Character's waiting reply with these steps; false when a person wrote after `answersSeq`. */
  schedule(characterId: string, answersSeq: number, steps: ReplyStep[]): boolean {
    if (this.newerHuman(answersSeq)) return false;
    this.sql.exec("DELETE FROM pending_replies WHERE character_id = ?", characterId);
    for (const s of steps) this.sql.exec("INSERT INTO pending_replies (character_id, answers_seq, at, kind, text) VALUES (?, ?, ?, ?, ?)", characterId, answersSeq, s.at, s.kind, s.text ?? "");
    return true;
  }

  /** A person wrote: every waiting reply goes, since the reply job of their new message answers instead. */
  clear(): void {
    this.sql.exec("DELETE FROM pending_replies");
  }

  /**
   * Runs the steps due at `now` in order through `run`, each taken off the queue first. The queue is read again before
   * each step, so a message from the person that arrives while one is sent (`clear`) stops the rest.
   */
  async runDue(now: number, run: (characterId: string, step: ReplyStep) => Promise<void>): Promise<void> {
    const due = this.sql.exec("SELECT id, character_id, answers_seq, at, kind, text FROM pending_replies WHERE at <= ? ORDER BY at, id", now).toArray();
    for (const row of due) {
      if (!this.sql.exec("SELECT 1 FROM pending_replies WHERE id = ?", row.id).toArray().length) continue;
      this.sql.exec("DELETE FROM pending_replies WHERE id = ?", row.id);
      if (this.newerHuman(row.answers_seq as number)) continue;
      await run(row.character_id as string, { at: row.at as number, kind: row.kind as ReplyStep["kind"], text: row.text as string });
    }
  }

  /** When the next step is due, or null. */
  nextAt(): number | null {
    return (this.sql.exec("SELECT MIN(at) AS at FROM pending_replies").toArray()[0]?.at as number | null) ?? null;
  }
}
