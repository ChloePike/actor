-- Confidence of each AI label of a block (JSON label -> 0..1); null for rule-based labels and older blocks
ALTER TABLE moderation_blocks ADD COLUMN scores TEXT;
-- Moderation queue: open reports of one reason
CREATE INDEX reports_open_reason ON reports (reason, id) WHERE status = 'open';
