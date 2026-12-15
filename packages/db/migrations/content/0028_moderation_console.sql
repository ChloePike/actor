-- The blocks of one item: a staff restore from the reports queue overturns the item's pending block, and the queue
-- shows quarantined uploads through their signed link.
CREATE INDEX moderation_blocks_subject ON moderation_blocks (subject, subject_id);

-- Who closed a report and when, for the console's "Done" list (NULL on reports closed before this migration)
ALTER TABLE reports ADD COLUMN resolved_by TEXT;
ALTER TABLE reports ADD COLUMN resolved_at INTEGER;
CREATE INDEX reports_resolved ON reports (resolved_at DESC, id DESC) WHERE resolved_at IS NOT NULL;
