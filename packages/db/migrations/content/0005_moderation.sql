-- Moderation: Stories can be taken down (and restored) without deleting them; reports are looked up per subject
ALTER TABLE stories ADD COLUMN removed_at INTEGER;
CREATE INDEX reports_subject ON reports (subject, subject_id, status);
