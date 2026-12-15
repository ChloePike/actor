-- Who can message the account (spec: Privacy > who can message me): everyone, with accounts it does not follow landing
-- in message requests first; only accounts it follows; or nobody. Existing chats keep working after a change.
ALTER TABLE accounts ADD COLUMN dm_policy TEXT NOT NULL DEFAULT 'everyone' CHECK (dm_policy IN ('everyone', 'following', 'nobody'));
-- Whether others see the account online (and when it was last online)
ALTER TABLE accounts ADD COLUMN show_online INTEGER NOT NULL DEFAULT 1;

-- A Character's asset library (spec: Asset reuse for Character images): images and videos its chats send before
-- anything is generated. The media row (content DB) is claimed with ref 'asset:<character_id>'.
-- tags: lowercase words separated by single spaces, matched against what the person asked for.
CREATE TABLE character_assets (
  id            TEXT PRIMARY KEY,
  character_id  TEXT NOT NULL,
  media_key     TEXT NOT NULL UNIQUE,
  kind          TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  width         INTEGER NOT NULL DEFAULT 0,
  height        INTEGER NOT NULL DEFAULT 0,
  duration_ms   INTEGER NOT NULL DEFAULT 0,
  tags          TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL
);
CREATE INDEX character_assets_owner ON character_assets (character_id, kind, id DESC);

-- What each person already received from a library: the same person never gets the same asset twice
CREATE TABLE character_asset_sends (
  user_id     TEXT NOT NULL,
  asset_id    TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, asset_id)
) WITHOUT ROWID;
