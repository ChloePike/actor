-- AI image generation from the composer (domain/creation). Points are charged at the start (ledger reason
-- 'generation', ref type 'ai_image'); pictures that fail are refunded when the job finishes. items: JSON
-- [{ key, width, height }] of the stored pictures, which are the requester's own uploads (u/<account>/gen-*).
CREATE TABLE ai_generations (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL,
  character_id  TEXT,
  prompt        TEXT NOT NULL,
  aspect        TEXT NOT NULL,
  count         INTEGER NOT NULL,
  nsfw          INTEGER NOT NULL DEFAULT 0,
  points        INTEGER NOT NULL,
  refunded      INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'cancelled')),
  items         TEXT NOT NULL DEFAULT '[]',
  started_at    INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX ai_generations_account ON ai_generations (account_id, id DESC);

-- A fan's chat asset request that nothing in the library fit: a new photo of the Character is generated
-- (chat.asset_generate job). price is the fan's chat.asset_points, frozen at the request and charged only once
-- the photo is sent; asset_id is the library row the photo became.
CREATE TABLE chat_asset_generations (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  character_id     TEXT NOT NULL,
  conversation_id  TEXT NOT NULL,
  hint             TEXT NOT NULL DEFAULT '',
  price            INTEGER NOT NULL,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'sent', 'failed')),
  asset_id         TEXT,
  charged          INTEGER NOT NULL DEFAULT 0,
  started_at       INTEGER,
  created_at       INTEGER NOT NULL
);
-- One open request per person and Character
CREATE UNIQUE INDEX chat_asset_generations_open ON chat_asset_generations (user_id, character_id) WHERE status IN ('pending', 'running');
