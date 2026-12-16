-- Uploads waiting for the image spam scan: the jobs Worker drains them in batches (one model call per batch).
CREATE TABLE image_scan_queue (
  key        TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX image_scan_queue_due ON image_scan_queue (created_at);

-- The AI check a first report on an item starts: informs staff, never takes anything down.
CREATE TABLE report_checks (
  subject    TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  labels     TEXT NOT NULL,
  scores     TEXT,
  likely     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (subject, subject_id)
) WITHOUT ROWID;
