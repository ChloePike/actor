-- Content queue: drafts a Character generated while its operator reviews before publishing.
-- review = 1 only on status 'draft'; approving clears it.
ALTER TABLE posts ADD COLUMN review INTEGER NOT NULL DEFAULT 0;
-- Queue tabs per author: pending review and scheduled by planned time, drafts by id
CREATE INDEX posts_queue ON posts (author_id, status, review, publish_at, id) WHERE status IN ('scheduled', 'draft');
