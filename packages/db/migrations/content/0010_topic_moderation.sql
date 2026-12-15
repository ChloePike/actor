-- Admin topic blocking. A blocked topic keeps indexing posts (unblocking restores it) but gets no trending score,
-- so it drops out of the trending index, and its page is not served.
ALTER TABLE topics ADD COLUMN blocked_at INTEGER;
CREATE INDEX topics_blocked ON topics (blocked_at DESC, tag DESC) WHERE blocked_at IS NOT NULL;

-- Topic page "Top" tab: the post's trending score, copied onto its hashtag rows by the score cron.
ALTER TABLE hashtags ADD COLUMN score REAL NOT NULL DEFAULT 0;
CREATE INDEX hashtags_top ON hashtags (tag, score DESC, post_id DESC);
-- Lets the cron reach the hashtag rows of recent posts through a post ID range (IDs are time-ordered).
CREATE INDEX hashtags_post ON hashtags (post_id);
