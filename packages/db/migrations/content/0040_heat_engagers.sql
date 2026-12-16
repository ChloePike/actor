-- Creator heat pool (creator.heat_pool.*): who engaged with whose content, one row per UTC month, kind and person,
-- so a month's heat score counts distinct people instead of repeated actions (like, unlike, like again adds nothing).
-- Written off the request path by the recommend.signal job; months before the previous one are pruned by the
-- 10-minute cron once their run is done.
CREATE TABLE heat_engagers (
  -- UTC month, YYYY-MM
  month       TEXT NOT NULL,
  -- Whose content: the post's author, the followed account, a series' owner and lead
  account_id  TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('like', 'bookmark', 'reply', 'repost', 'follow', 'watch')),
  engager_id  TEXT NOT NULL,
  PRIMARY KEY (month, account_id, kind, engager_id)
) WITHOUT ROWID;
