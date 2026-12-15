-- Update cadence chosen by the creator, shown on the "caught up" board when no episode is scheduled
ALTER TABLE series ADD COLUMN cadence TEXT CHECK (cadence IN ('daily', 'twice_weekly', 'weekly', 'irregular'));

-- Episode likes and comments. Like and comment counts are merged by CounterShard (keys "e:<episodeId>").
ALTER TABLE episodes ADD COLUMN comments INTEGER NOT NULL DEFAULT 0;
CREATE TABLE episode_likes (
  account_id  TEXT NOT NULL,
  episode_id  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (account_id, episode_id)
) WITHOUT ROWID;
CREATE TABLE episode_comments (
  id          TEXT PRIMARY KEY,
  episode_id  TEXT NOT NULL,
  author_id   TEXT NOT NULL,
  text        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX episode_comments_episode ON episode_comments (episode_id, id);

-- Poster image moderation verdict; NULL until scanned
ALTER TABLE episodes ADD COLUMN poster_moderation TEXT CHECK (poster_moderation IN ('ok', 'blocked'));
-- Next scheduled episode of a series ("caught up" board)
CREATE INDEX episodes_scheduled ON episodes (series_id, publish_at) WHERE status = 'ready';

-- Series search by title. series and its index live in the same database, so triggers keep them in step inside
-- the writing transaction instead of a search.index job. Only visible series are indexed.
CREATE VIRTUAL TABLE series_fts USING fts5 (title, content='', contentless_delete=1, tokenize='trigram');
CREATE TRIGGER series_fts_insert AFTER INSERT ON series WHEN new.status IN ('ongoing', 'completed') BEGIN
  INSERT INTO series_fts (rowid, title) VALUES (new.rowid, new.title);
END;
CREATE TRIGGER series_fts_update AFTER UPDATE OF title, status ON series BEGIN
  DELETE FROM series_fts WHERE rowid = old.rowid;
  INSERT INTO series_fts (rowid, title) SELECT new.rowid, new.title WHERE new.status IN ('ongoing', 'completed');
END;
CREATE TRIGGER series_fts_delete AFTER DELETE ON series BEGIN
  DELETE FROM series_fts WHERE rowid = old.rowid;
END;
INSERT INTO series_fts (rowid, title) SELECT rowid, title FROM series WHERE status IN ('ongoing', 'completed');
