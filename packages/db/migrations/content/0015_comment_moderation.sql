-- Episode comments get likes, the AI check and reports. Post replies are posts and already have all three.
-- likes is merged by CounterShard (key "c:<commentId>", commentCounterKey). removed_at hides a comment taken down by
-- the AI check or by staff; restore clears it.
ALTER TABLE episode_comments ADD COLUMN likes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE episode_comments ADD COLUMN removed_at INTEGER;
DROP INDEX episode_comments_episode;
CREATE INDEX episode_comments_live ON episode_comments (episode_id, id) WHERE removed_at IS NULL;

CREATE TABLE episode_comment_likes (
  account_id  TEXT NOT NULL,
  comment_id  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (account_id, comment_id)
) WITHOUT ROWID;

-- 'comment' (an episode comment) as a report and block-log subject. SQLite cannot alter a CHECK, so both tables are
-- rebuilt; neither is referenced by a foreign key.
CREATE TABLE reports_new (
  id          TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL,
  subject     TEXT NOT NULL CHECK (subject IN ('post', 'account', 'story', 'episode', 'message', 'comment')),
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

CREATE TABLE moderation_blocks_new (
  id          TEXT PRIMARY KEY,
  subject     TEXT NOT NULL CHECK (subject IN ('post', 'character', 'media', 'comment')),
  subject_id  TEXT NOT NULL,
  owner_id    TEXT,
  labels      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
INSERT INTO moderation_blocks_new (id, subject, subject_id, owner_id, labels, created_at)
  SELECT id, subject, subject_id, owner_id, labels, created_at FROM moderation_blocks;
DROP TABLE moderation_blocks;
ALTER TABLE moderation_blocks_new RENAME TO moderation_blocks;
