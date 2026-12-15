-- Story sounds: audio a user uploaded once and any Story can reuse ("use this sound"). The upload is claimed in the
-- media registry as 'sound:<id>'. uses counts the Stories made with it. removed_at is a staff takedown: Stories that
-- use the sound play without it, and restore brings it back.
CREATE TABLE sounds (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL,
  title       TEXT NOT NULL,
  media_key   TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  uses        INTEGER NOT NULL DEFAULT 0,
  removed_at  INTEGER,
  created_at  INTEGER NOT NULL
);

-- The Story's sound and where its clip starts; the clip runs for the Story's own length.
ALTER TABLE stories ADD COLUMN sound_id TEXT;
ALTER TABLE stories ADD COLUMN sound_start_ms INTEGER;
-- Sound page: Stories using a sound, newest first
CREATE INDEX stories_sound ON stories (sound_id, id) WHERE sound_id IS NOT NULL;

-- 'sound' as a report subject. SQLite cannot alter a CHECK, so the table is rebuilt; nothing references it by a
-- foreign key.
CREATE TABLE reports_new (
  id          TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL,
  subject     TEXT NOT NULL CHECK (subject IN ('post', 'account', 'story', 'episode', 'message', 'comment', 'sound')),
  subject_id  TEXT NOT NULL,
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  created_at  INTEGER NOT NULL
);
INSERT INTO reports_new (id, reporter_id, subject, subject_id, reason, status, created_at)
  SELECT id, reporter_id, subject, subject_id, reason, status, created_at FROM reports;
DROP TABLE reports;
ALTER TABLE reports_new RENAME TO reports;
CREATE INDEX reports_open ON reports (status, id);
CREATE INDEX reports_subject ON reports (subject, subject_id, status);
CREATE INDEX reports_open_subject ON reports (subject, subject_id) WHERE status = 'open';
