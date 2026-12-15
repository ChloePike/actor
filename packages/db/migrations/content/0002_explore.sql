-- Topics: one row per hashtag. posts is the lifetime count shown in the UI; score is recomputed by the
-- 10-minute cron from topic_hours (recent posts, linearly decayed over 24 hours) and is 0 for idle tags.
CREATE TABLE topics (
  tag           TEXT PRIMARY KEY COLLATE NOCASE,
  posts         INTEGER NOT NULL DEFAULT 0,
  score         REAL NOT NULL DEFAULT 0,
  last_post_at  INTEGER NOT NULL
) WITHOUT ROWID;
-- Covering for the trending list; idle tags stay out of the index
CREATE INDEX topics_trending ON topics (score DESC, tag DESC, posts) WHERE score > 0;

-- Posts per tag per hour (hour = epoch ms / 3600000); rows older than a day are pruned by the cron
CREATE TABLE topic_hours (
  hour   INTEGER NOT NULL,
  tag    TEXT NOT NULL COLLATE NOCASE,
  posts  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, tag)
) WITHOUT ROWID;

-- Topic page: hashtags (tag, post_id) is already ordered by post ID, which is time-ordered.

-- Drama ranking and shelf: one ordered range over both visible statuses. It replaces series_shelf, which needed
-- a sort for the IN list; keeping both would double the index writes of the score cron.
CREATE INDEX series_rank ON series (score DESC, id DESC) WHERE status IN ('ongoing', 'completed');
DROP INDEX series_shelf;
