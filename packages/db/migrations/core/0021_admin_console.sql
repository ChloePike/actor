-- Admin console: reserved usernames, Character pause and official mark, featured slots, chart hiding, drama
-- categories, announcements, copy overrides, activity and daily stats, model usage and cost alerts.

-- Names nobody may take at sign-up, Character creation or a username change. Staff creating official Characters may.
CREATE TABLE reserved_usernames (
  name        TEXT PRIMARY KEY COLLATE NOCASE,
  note        TEXT,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL
) WITHOUT ROWID;

-- Staff pause of a Character's auto-production (auto-posts and proactive comments); chat replies continue.
ALTER TABLE characters ADD COLUMN production_paused_at INTEGER;
ALTER TABLE characters ADD COLUMN official INTEGER NOT NULL DEFAULT 0;
CREATE INDEX characters_official ON characters (account_id) WHERE official = 1;
CREATE INDEX characters_paused ON characters (account_id) WHERE production_paused_at IS NOT NULL;

-- Hand-picked items shown on a surface: the explore strip and the drama shelf's featured row.
CREATE TABLE featured_slots (
  id          TEXT PRIMARY KEY,
  placement   TEXT NOT NULL CHECK (placement IN ('explore', 'drama')),
  subject     TEXT NOT NULL CHECK (subject IN ('post', 'account', 'series')),
  subject_id  TEXT NOT NULL,
  weight      INTEGER NOT NULL DEFAULT 0,
  starts_at   INTEGER NOT NULL,
  ends_at     INTEGER,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX featured_slots_placement ON featured_slots (placement, weight DESC, id);

-- Entries staff took off a ranking (explore charts); the ranking reads skip them.
CREATE TABLE chart_hidden (
  chart       TEXT NOT NULL CHECK (chart IN ('characters', 'rising', 'drama')),
  subject_id  TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (chart, subject_id)
) WITHOUT ROWID;

-- Drama shelf categories are curated: the category list and names are admin config (drama.categories).
CREATE TABLE drama_categories (
  category    TEXT NOT NULL,
  series_id   TEXT NOT NULL,
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (category, series_id)
) WITHOUT ROWID;
CREATE INDEX drama_categories_order ON drama_categories (category, position, series_id);

-- In-app announcement banner. audience: everyone, accounts without a membership, members.
CREATE TABLE announcements (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  body          TEXT NOT NULL DEFAULT '',
  link_url      TEXT,
  audience      TEXT NOT NULL CHECK (audience IN ('all', 'free', 'members')),
  -- NULL = every locale
  locale        TEXT,
  starts_at     INTEGER NOT NULL,
  ends_at       INTEGER,
  created_by    TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  cancelled_at  INTEGER
);
CREATE INDEX announcements_live ON announcements (starts_at DESC) WHERE cancelled_at IS NULL;

-- Admin edits of the bundled i18n catalogs, merged over them in the web app.
CREATE TABLE copy_overrides (
  locale      TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL,
  updated_by  TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (locale, key)
) WITHOUT ROWID;

-- One row per account per UTC day it signed in or refreshed a session (DAU/WAU, retention). Pruned after 60 days.
CREATE TABLE daily_active (
  day         TEXT NOT NULL,
  account_id  TEXT NOT NULL,
  PRIMARY KEY (day, account_id)
) WITHOUT ROWID;

-- Daily aggregates for the dashboard (UTC days). Computed metrics are rewritten by the hourly rollup; message counts
-- are added by CounterShard (key "s:<day>:<metric>").
CREATE TABLE stats_daily (
  day     TEXT NOT NULL,
  metric  TEXT NOT NULL,
  value   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, metric)
) WITHOUT ROWID;

-- Model calls per UTC day, purpose and model; cost in millionths of a USD from ai.prices (or the provider's own figure).
CREATE TABLE model_usage_daily (
  day            TEXT NOT NULL,
  purpose        TEXT NOT NULL,
  model          TEXT NOT NULL,
  calls          INTEGER NOT NULL DEFAULT 0,
  failures       INTEGER NOT NULL DEFAULT 0,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_micros    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, purpose, model)
) WITHOUT ROWID;

-- Generation cost per Character per UTC day (calls made for that Character).
CREATE TABLE character_cost_daily (
  day           TEXT NOT NULL,
  character_id  TEXT NOT NULL,
  cost_micros   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, character_id)
) WITHOUT ROWID;
CREATE INDEX character_cost_daily_top ON character_cost_daily (day, cost_micros DESC);

-- Budget alerts, one per day and scope ('total' or a Character id), so staff are told once.
CREATE TABLE cost_alerts (
  day           TEXT NOT NULL,
  scope         TEXT NOT NULL,
  cost_micros   INTEGER NOT NULL,
  limit_micros  INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  dismissed_at  INTEGER,
  PRIMARY KEY (day, scope)
) WITHOUT ROWID;
