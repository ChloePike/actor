-- Heat pool views (creator.heat_pool.weights.view): kind 'view' = saw one of the account's posts on screen
-- (POST /posts/views, written by the posts.viewed job). SQLite cannot change a CHECK, so the table is rebuilt.
CREATE TABLE heat_engagers_new (
  -- UTC month, YYYY-MM
  month       TEXT NOT NULL,
  -- Whose content: the post's author, the followed account, a series' owner and lead
  account_id  TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('like', 'bookmark', 'reply', 'repost', 'follow', 'watch', 'view')),
  engager_id  TEXT NOT NULL,
  PRIMARY KEY (month, account_id, kind, engager_id)
) WITHOUT ROWID;
INSERT INTO heat_engagers_new (month, account_id, kind, engager_id) SELECT month, account_id, kind, engager_id FROM heat_engagers;
DROP TABLE heat_engagers;
ALTER TABLE heat_engagers_new RENAME TO heat_engagers;
