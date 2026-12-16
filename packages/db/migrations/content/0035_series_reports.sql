-- 'series' as a report subject (series page menu, board DramaSeriesMenu). SQLite cannot alter a CHECK, so the table is
-- rebuilt as in 0026, keeping the resolution columns of 0028; nothing references it by a foreign key.
CREATE TABLE reports_new (
  id          TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL,
  subject     TEXT NOT NULL CHECK (subject IN ('post', 'account', 'story', 'episode', 'message', 'comment', 'sound', 'group', 'series')),
  subject_id  TEXT NOT NULL,
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  created_at  INTEGER NOT NULL,
  resolved_by TEXT,
  resolved_at INTEGER
);
INSERT INTO reports_new (id, reporter_id, subject, subject_id, reason, status, created_at, resolved_by, resolved_at)
  SELECT id, reporter_id, subject, subject_id, reason, status, created_at, resolved_by, resolved_at FROM reports;
DROP TABLE reports;
ALTER TABLE reports_new RENAME TO reports;
CREATE INDEX reports_open ON reports (status, id);
CREATE INDEX reports_subject ON reports (subject, subject_id, status);
CREATE INDEX reports_open_subject ON reports (subject, subject_id) WHERE status = 'open';
CREATE INDEX reports_resolved ON reports (resolved_at DESC, id DESC) WHERE resolved_at IS NOT NULL;
