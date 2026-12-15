-- The rest of the nightly pass (packages/harness memory/night.ts) and per-person time zones.

-- An IANA time zone, set from the browser on sign-in or in settings; NULL falls back to ai.default_timezone.
ALTER TABLE accounts ADD COLUMN time_zone TEXT;
-- Characters may send the first text a night wrote (Settings); on until switched off.
ALTER TABLE accounts ADD COLUMN text_first INTEGER NOT NULL DEFAULT 1;

-- What the night wrote for the pair. dream: shown once on the "previously on" card; intentions: JSON array, cleared
-- by the next reply; feeling: JSON {day, mood, lately, open} (harness memory/feeling.ts); first_text: waiting to be
-- sent in the morning. crisis_at: the last turn read as talk of self-harm (check_in_from is cleared once safe).
ALTER TABLE relationships ADD COLUMN dream TEXT;
ALTER TABLE relationships ADD COLUMN intentions TEXT;
ALTER TABLE relationships ADD COLUMN feeling TEXT;
ALTER TABLE relationships ADD COLUMN first_text TEXT;
ALTER TABLE relationships ADD COLUMN crisis_at INTEGER;
-- When the pair's next night is due: the person's local memory.nightHour after their last message. The cron reads
-- only due rows through this index, so its cost follows the nights due, not the relationships.
ALTER TABLE relationships ADD COLUMN night_due INTEGER;
CREATE INDEX relationships_night_due ON relationships(night_due) WHERE night_due IS NOT NULL;
DROP INDEX relationships_active;

-- Each night's recap bullets (the "previously on" card), one row per local day of the chat it read.
CREATE TABLE episodes (
  user_id      TEXT NOT NULL REFERENCES accounts(id),
  character_id TEXT NOT NULL REFERENCES accounts(id),
  day          TEXT NOT NULL,
  -- JSON array of strings
  bullets      TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, character_id, day)
) WITHOUT ROWID;

-- A note folded into a gist is hidden from prompts, so its vector goes; if the gist goes and leaves it uncovered by
-- any other gist, it is shown again and its vector comes back.
CREATE TRIGGER memories_gist_vectors AFTER INSERT ON memories WHEN NEW.merged_from IS NOT NULL BEGIN
  INSERT OR REPLACE INTO vector_outbox (memory_id, op) SELECT value, 'delete' FROM json_each(NEW.merged_from);
END;
CREATE TRIGGER memories_gist_gone_vectors AFTER DELETE ON memories WHEN OLD.merged_from IS NOT NULL BEGIN
  INSERT OR REPLACE INTO vector_outbox (memory_id, op)
    SELECT o.id, 'put' FROM memories o, json_each(OLD.merged_from) j
    WHERE o.id = j.value AND o.user_id = OLD.user_id
      AND NOT EXISTS (SELECT 1 FROM memories g, json_each(g.merged_from) k WHERE g.user_id = OLD.user_id AND g.merged_from IS NOT NULL AND k.value = o.id);
END;
-- Gists folded before this migration.
INSERT OR REPLACE INTO vector_outbox (memory_id, op) SELECT j.value, 'delete' FROM memories g, json_each(g.merged_from) j WHERE g.merged_from IS NOT NULL;
