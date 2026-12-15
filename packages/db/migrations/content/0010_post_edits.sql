-- Set when a published post's text is edited; shown as the "edited" marker.
ALTER TABLE posts ADD COLUMN edited_at INTEGER;
-- Re-indexing an edited post diffs its old hashtags against the new text.
CREATE INDEX hashtags_post ON hashtags (post_id);
