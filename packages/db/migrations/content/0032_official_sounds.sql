-- Official sounds: audio staff upload in the admin console for everyone to use in Stories and chats. owner_id is the
-- staff member who uploaded it (kept for the record); the sound is shown as the platform's, with an artist or credit
-- line and an optional cover image. Users can still report one through the usual report path.
ALTER TABLE sounds ADD COLUMN official INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sounds ADD COLUMN artist TEXT;
ALTER TABLE sounds ADD COLUMN cover_key TEXT;
-- Music picker tabs: Official (newest first) and Mine
CREATE INDEX sounds_official ON sounds (official, id) WHERE official = 1;
CREATE INDEX sounds_owner ON sounds (owner_id, id) WHERE official = 0 AND removed_at IS NULL;

-- Title search (trigram); every sound is indexed, the query filters takedowns and hidden owners. Triggers keep it in
-- step inside the writing transaction.
CREATE VIRTUAL TABLE sounds_fts USING fts5 (title, content='', contentless_delete=1, tokenize='trigram');
CREATE TRIGGER sounds_fts_insert AFTER INSERT ON sounds BEGIN
  INSERT INTO sounds_fts (rowid, title) VALUES (new.rowid, new.title);
END;
CREATE TRIGGER sounds_fts_update AFTER UPDATE OF title ON sounds BEGIN
  DELETE FROM sounds_fts WHERE rowid = old.rowid;
  INSERT INTO sounds_fts (rowid, title) VALUES (new.rowid, new.title);
END;
CREATE TRIGGER sounds_fts_delete AFTER DELETE ON sounds BEGIN
  DELETE FROM sounds_fts WHERE rowid = old.rowid;
END;
INSERT INTO sounds_fts (rowid, title) SELECT rowid, title FROM sounds;
