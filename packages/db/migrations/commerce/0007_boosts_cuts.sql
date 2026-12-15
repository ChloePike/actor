-- Boost by impressions: points buy a number of impressions (boost.points_per_1000 at purchase time) to be served in
-- labeled promoted slots before ends_at. served is merged in from CounterShard (keys "b:<boostId>:<day>"), so it can
-- overshoot by a few seconds of traffic; spent never exceeds the budget. Unspent points are refunded when the boost
-- is canceled or runs out of time. Replaces the hour-based table, which nothing wrote yet.
DROP TABLE boosts;
CREATE TABLE boosts (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL,
  post_id       TEXT NOT NULL,
  budget        INTEGER NOT NULL CHECK (budget > 0),
  impressions   INTEGER NOT NULL CHECK (impressions > 0),
  served        INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL CHECK (status IN ('active', 'completed', 'canceled')),
  -- Points kept once finished (budget pro rata to served impressions); the rest was refunded
  spent         INTEGER,
  -- The author's counters at the start, so results show what changed while the boost ran
  start_followers INTEGER NOT NULL DEFAULT 0,
  start_likes   INTEGER NOT NULL DEFAULT 0,
  start_replies INTEGER NOT NULL DEFAULT 0,
  start_reposts INTEGER NOT NULL DEFAULT 0,
  ends_at       INTEGER NOT NULL,
  ended_at      INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX boosts_account ON boosts (account_id, id DESC);
-- Settlement in the minute cron, and the admin list of running boosts
CREATE INDEX boosts_active ON boosts (status, ends_at) WHERE status = 'active';
CREATE INDEX boosts_post ON boosts (post_id, status);
CREATE INDEX boosts_all ON boosts (id DESC);

CREATE TABLE boost_daily (
  boost_id     TEXT NOT NULL,
  -- UTC day, YYYY-MM-DD
  day          TEXT NOT NULL,
  impressions  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (boost_id, day)
) WITHOUT ROWID;

-- Per-account platform cut overrides set in admin, one row per category (a primary key read on every transfer).
CREATE TABLE cut_overrides (
  account_id  TEXT NOT NULL,
  category    TEXT NOT NULL CHECK (category IN ('tip', 'message', 'drama', 'payout')),
  pct         REAL NOT NULL CHECK (pct >= 0 AND pct <= 100),
  note        TEXT,
  updated_by  TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (account_id, category)
) WITHOUT ROWID;
CREATE INDEX cut_overrides_time ON cut_overrides (updated_at, account_id, category);

