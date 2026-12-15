-- "Notify me when this account posts" (profile bell): the subscriber gets a new_post notification for each top-level
-- post they may see. Keyed by the account, paged by subscriber in the notify.subscribers job.
CREATE TABLE post_subscriptions (
  account_id     TEXT NOT NULL,
  subscriber_id  TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  PRIMARY KEY (account_id, subscriber_id)
) WITHOUT ROWID;
CREATE INDEX post_subscriptions_subscriber ON post_subscriptions (subscriber_id);

-- Followed topics are account_interests rows; this keeps their count per tag, moved in the same batch as the row.
CREATE TABLE topic_followers (
  tag  TEXT PRIMARY KEY COLLATE NOCASE,
  n    INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
INSERT INTO topic_followers (tag, n) SELECT tag, COUNT(*) FROM account_interests GROUP BY tag;

-- Rising rankings per period (day, week, month), rebuilt hourly from follow_days, which now keeps 30 days.
CREATE TABLE account_growth (
  period      TEXT NOT NULL CHECK (period IN ('day', 'week', 'month')),
  account_id  TEXT NOT NULL,
  growth      INTEGER NOT NULL,
  PRIMARY KEY (period, account_id)
) WITHOUT ROWID;
CREATE INDEX account_growth_rank ON account_growth (period, growth DESC, account_id DESC);
INSERT INTO account_growth (period, account_id, growth) SELECT 'week', account_id, growth FROM character_growth;
DROP TABLE character_growth;
