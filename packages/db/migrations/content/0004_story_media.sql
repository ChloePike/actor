-- Story viewers list for owners, most recent first
CREATE INDEX story_views_recent ON story_views (story_id, created_at DESC, viewer_id DESC);

-- Expiry sweep: oldest expired Stories first
CREATE INDEX stories_expiry ON stories (expires_at);

-- What an upload is attached to ('story:<id>'). A Story claims its key, so a key is never shared by two Stories
-- and the expiry sweep can delete the object together with the Story.
ALTER TABLE media ADD COLUMN ref TEXT;
-- Image moderation verdict; NULL until scanned
ALTER TABLE media ADD COLUMN moderation TEXT CHECK (moderation IN ('ok', 'blocked'));

-- AI moderation block log, read by the admin console. labels is a JSON array of the labels that crossed their threshold.
CREATE TABLE moderation_blocks (
  id          TEXT PRIMARY KEY,
  subject     TEXT NOT NULL CHECK (subject IN ('post', 'character', 'media')),
  subject_id  TEXT NOT NULL,
  owner_id    TEXT,
  labels      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
