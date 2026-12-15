-- Characters "Rising" ranking: net follower change per Character per UTC day (day = epoch ms / 86400000),
-- written in the same batch as the follow edge. Rows older than the window are pruned by the hourly refresh.
CREATE TABLE follow_days (
  day         INTEGER NOT NULL,
  account_id  TEXT NOT NULL,
  delta       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, account_id)
) WITHOUT ROWID;

-- Net follower growth over the window, rebuilt from follow_days by the hourly refresh; only Characters that grew.
CREATE TABLE character_growth (
  account_id  TEXT PRIMARY KEY,
  growth      INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX character_growth_rank ON character_growth (growth DESC, account_id DESC);

-- Display-name prefix search for inputs too short for the trigram index (1-2 character names are common in CJK).
-- SQLite's lower() folds ASCII only; the query side folds the same way.
CREATE INDEX accounts_display_prefix ON accounts (lower(display_name)) WHERE status = 'active';
