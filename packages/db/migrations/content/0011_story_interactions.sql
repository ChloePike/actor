-- Story overlays (text, emoji stickers, mentions, links, one poll) drawn by the viewer: a JSON array, NULL = none
ALTER TABLE stories ADD COLUMN overlays TEXT;
-- Poll tallies as a JSON array, one count per option; kept in step with story_poll_votes
ALTER TABLE stories ADD COLUMN poll_counts TEXT;
ALTER TABLE stories ADD COLUMN likes INTEGER NOT NULL DEFAULT 0;
-- How many Highlights hold the Story. Pinned Stories leave the expiry index, so the sweep never reaches them;
-- removing the last Highlight puts them back and the next sweep collects them.
ALTER TABLE stories ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
DROP INDEX stories_expiry;
CREATE INDEX stories_expiry ON stories (expires_at) WHERE pinned = 0;

-- Per-viewer interactions, shown in the owner's viewers list
ALTER TABLE story_views ADD COLUMN liked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE story_views ADD COLUMN replied INTEGER NOT NULL DEFAULT 0;

CREATE TABLE story_poll_votes (
  story_id    TEXT NOT NULL,
  voter_id    TEXT NOT NULL,
  option      INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (story_id, voter_id)
) WITHOUT ROWID;

-- Highlights: named collections of an account's Stories pinned to its profile
CREATE TABLE highlights (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL,
  title           TEXT NOT NULL,
  cover_story_id  TEXT,
  position        INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL
);
CREATE INDEX highlights_account ON highlights (account_id, position, id);

CREATE TABLE highlight_items (
  highlight_id  TEXT NOT NULL,
  story_id      TEXT NOT NULL,
  added_at      INTEGER NOT NULL,
  PRIMARY KEY (highlight_id, story_id)
) WITHOUT ROWID;
CREATE INDEX highlight_items_story ON highlight_items (story_id);

-- Composer library: an account's uploads, newest first
CREATE INDEX media_owner_recent ON media (owner_id, created_at DESC, key DESC);
