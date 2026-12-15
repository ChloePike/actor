-- Q&A answers go through the AI text check after the fact; removed_at hides one it blocked from the author's list.
ALTER TABLE story_answers ADD COLUMN removed_at INTEGER;

-- 'answer' (a Q&A answer, subject_id "<storyId>:<responderId>") as a block-log subject. SQLite cannot alter a CHECK,
-- so the table is rebuilt; nothing references it by a foreign key.
CREATE TABLE moderation_blocks_new (
  id          TEXT PRIMARY KEY,
  subject     TEXT NOT NULL CHECK (subject IN ('post', 'character', 'media', 'comment', 'answer')),
  subject_id  TEXT NOT NULL,
  owner_id    TEXT,
  labels      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
INSERT INTO moderation_blocks_new (id, subject, subject_id, owner_id, labels, created_at)
  SELECT id, subject, subject_id, owner_id, labels, created_at FROM moderation_blocks;
DROP TABLE moderation_blocks;
ALTER TABLE moderation_blocks_new RENAME TO moderation_blocks;
