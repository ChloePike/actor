-- 'group' (a group chat, by its conversation id) as a report subject. SQLite cannot alter a CHECK, so the table is
-- rebuilt as in 0024; nothing references it by a foreign key.
CREATE TABLE reports_new (
  id          TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL,
  subject     TEXT NOT NULL CHECK (subject IN ('post', 'account', 'story', 'episode', 'message', 'comment', 'sound', 'group')),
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
