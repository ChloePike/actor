-- The nightly memory pass (packages/harness memory/night.ts).

-- A gist folded from other notes: JSON array of the originals' ids. The originals stay, hidden from prompts while the
-- gist stands, so deleting any of them deletes the gist and "forget that" reaches it.
ALTER TABLE memories ADD COLUMN merged_from TEXT;
CREATE TRIGGER memories_gist_delete AFTER DELETE ON memories WHEN OLD.merged_from IS NULL BEGIN
  DELETE FROM memories WHERE user_id = OLD.user_id AND merged_from IS NOT NULL
    AND EXISTS (SELECT 1 FROM json_each(memories.merged_from) WHERE value = OLD.id);
END;

-- The direct chat the pair talks in (set by each reply), so the night can read it; and when the last night ran:
-- lines after it are the next night's.
ALTER TABLE relationships ADD COLUMN conversation_id TEXT;
ALTER TABLE relationships ADD COLUMN night_at INTEGER;
CREATE INDEX relationships_active ON relationships(last_user_message_at, user_id, character_id);
