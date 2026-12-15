-- content: posts, stories, drama, engagement, reports, search
-- Counters (likes, views) are merged in CounterShard Durable Objects and flushed in batches; a like does not write this table directly.

CREATE TABLE posts (
  id            TEXT PRIMARY KEY,
  author_id     TEXT NOT NULL,
  -- Actual poster when an agency member posts on behalf of a Character
  posted_by     TEXT,
  kind          TEXT NOT NULL DEFAULT 'post' CHECK (kind IN ('post', 'reply', 'repost', 'quote')),
  text          TEXT NOT NULL DEFAULT '',
  media         TEXT NOT NULL DEFAULT '[]',
  nsfw          INTEGER NOT NULL DEFAULT 0,
  reply_to      TEXT,
  root_id       TEXT,
  quote_of      TEXT,
  repost_of     TEXT,
  status        TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('scheduled', 'draft', 'published', 'removed')),
  publish_at    INTEGER,
  likes         INTEGER NOT NULL DEFAULT 0,
  replies       INTEGER NOT NULL DEFAULT 0,
  reposts       INTEGER NOT NULL DEFAULT 0,
  views         INTEGER NOT NULL DEFAULT 0,
  -- Paid boost: extra ranking weight until this time
  boost_until   INTEGER,
  score         REAL NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
-- Profile "Posts" tab: by author, newest first
CREATE INDEX posts_author ON posts (author_id, id DESC) WHERE status = 'published' AND kind <> 'reply';
CREATE INDEX posts_replies ON posts (reply_to, id) WHERE reply_to IS NOT NULL AND status = 'published';
CREATE INDEX posts_scheduled ON posts (publish_at) WHERE status = 'scheduled';
CREATE INDEX posts_trending ON posts (score DESC, id DESC) WHERE status = 'published' AND kind IN ('post', 'quote');
CREATE INDEX posts_boosted ON posts (boost_until) WHERE boost_until IS NOT NULL;

CREATE TABLE likes (
  account_id  TEXT NOT NULL,
  post_id     TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (account_id, post_id)
) WITHOUT ROWID;
CREATE INDEX likes_account_time ON likes (account_id, created_at DESC, post_id);

CREATE TABLE bookmarks (
  account_id  TEXT NOT NULL,
  post_id     TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (account_id, post_id)
) WITHOUT ROWID;
CREATE INDEX bookmarks_account_time ON bookmarks (account_id, created_at DESC, post_id);

CREATE TABLE stories (
  id          TEXT PRIMARY KEY,
  author_id   TEXT NOT NULL,
  posted_by   TEXT,
  media       TEXT NOT NULL,
  nsfw        INTEGER NOT NULL DEFAULT 0,
  expires_at  INTEGER NOT NULL,
  views       INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX stories_author_live ON stories (author_id, expires_at, id);

CREATE TABLE story_views (
  story_id    TEXT NOT NULL,
  viewer_id   TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (story_id, viewer_id)
) WITHOUT ROWID;

-- Drama: a series belongs to one lead Character and may have supporting Characters
CREATE TABLE series (
  id              TEXT PRIMARY KEY,
  lead_id         TEXT NOT NULL,
  owner_id        TEXT NOT NULL,
  title           TEXT NOT NULL,
  synopsis        TEXT NOT NULL DEFAULT '',
  cover_key       TEXT,
  nsfw            INTEGER NOT NULL DEFAULT 0,
  -- Pricing (JSON): free / per_episode / series_only
  pricing         TEXT NOT NULL DEFAULT '{"mode":"free"}',
  status          TEXT NOT NULL DEFAULT 'ongoing' CHECK (status IN ('draft', 'ongoing', 'completed', 'removed')),
  episodes        INTEGER NOT NULL DEFAULT 0,
  followers       INTEGER NOT NULL DEFAULT 0,
  views           INTEGER NOT NULL DEFAULT 0,
  score           REAL NOT NULL DEFAULT 0,
  last_episode_at INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX series_lead ON series (lead_id, id DESC);
CREATE INDEX series_shelf ON series (status, score DESC, id DESC);
CREATE INDEX series_updated ON series (last_episode_at DESC, id DESC) WHERE status = 'ongoing';

CREATE TABLE series_cast (
  series_id     TEXT NOT NULL,
  character_id  TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('lead', 'supporting')),
  PRIMARY KEY (series_id, character_id)
) WITHOUT ROWID;
CREATE INDEX series_cast_character ON series_cast (character_id);

CREATE TABLE episodes (
  id            TEXT PRIMARY KEY,
  series_id     TEXT NOT NULL,
  idx           INTEGER NOT NULL,
  title         TEXT NOT NULL DEFAULT '',
  source_key    TEXT NOT NULL,
  -- Set when the transcoding container finishes
  hls_key       TEXT,
  poster_key    TEXT,
  duration_ms   INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'ready', 'failed', 'published', 'removed')),
  publish_at    INTEGER,
  -- External OIDC client that delivered the episode
  source_client TEXT,
  views         INTEGER NOT NULL DEFAULT 0,
  likes         INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  UNIQUE (series_id, idx)
);
CREATE INDEX episodes_feed ON episodes (status, id DESC);

-- Series follows ("following" shelf)
CREATE TABLE series_follows (
  account_id  TEXT NOT NULL,
  series_id   TEXT NOT NULL,
  last_idx    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (account_id, series_id)
) WITHOUT ROWID;
CREATE INDEX series_follows_series ON series_follows (series_id);

CREATE TABLE hashtags (
  tag       TEXT NOT NULL COLLATE NOCASE,
  post_id   TEXT NOT NULL,
  PRIMARY KEY (tag, post_id)
) WITHOUT ROWID;

CREATE TABLE reports (
  id          TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL,
  subject     TEXT NOT NULL CHECK (subject IN ('post', 'account', 'story', 'episode', 'message')),
  subject_id  TEXT NOT NULL,
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  created_at  INTEGER NOT NULL
);
CREATE INDEX reports_open ON reports (status, id);

-- Media registry: recorded at presign time, tracks processing state
CREATE TABLE media (
  key         TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio')),
  bytes       INTEGER NOT NULL DEFAULT 0,
  width       INTEGER,
  height      INTEGER,
  duration_ms INTEGER,
  hls_key     TEXT,
  status      TEXT NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded', 'processing', 'ready', 'failed')),
  created_at  INTEGER NOT NULL
) WITHOUT ROWID;

-- Full-text search (posts, accounts)
CREATE VIRTUAL TABLE posts_fts USING fts5 (text, content='', contentless_delete=1, tokenize='trigram');
CREATE VIRTUAL TABLE accounts_fts USING fts5 (username, display_name, content='', contentless_delete=1, tokenize='trigram');
