-- Answers to a Story's Q&A sticker: one per viewer, final. Read only by the author's managers.
CREATE TABLE story_answers (
  story_id      TEXT NOT NULL,
  responder_id  TEXT NOT NULL,
  text          TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (story_id, responder_id)
) WITHOUT ROWID;
CREATE INDEX story_answers_recent ON story_answers (story_id, created_at DESC, responder_id DESC);
-- Kept in step with story_answers
ALTER TABLE stories ADD COLUMN answers INTEGER NOT NULL DEFAULT 0;

-- The viewer's quick reaction (one emoji, the latest replaces it), shown in the owner's viewers list
ALTER TABLE story_views ADD COLUMN reaction TEXT;
