-- Character memory and relationships (packages/harness). One row per note a Character keeps about a person.
-- scope: 'global' (real-life facts every Character of theirs may know) or a Character account id.
CREATE TABLE memories (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES accounts(id),
  scope            TEXT NOT NULL,
  text             TEXT NOT NULL,
  source           TEXT NOT NULL DEFAULT 'chat' CHECK (source IN ('chat', 'user')),
  -- Who it is about: the person, or the Character's own words about itself and its promises
  subject          TEXT NOT NULL DEFAULT 'user' CHECK (subject IN ('user', 'character', 'promise')),
  importance       INTEGER NOT NULL DEFAULT 2 CHECK (importance BETWEEN 1 AND 3),
  feeling          TEXT,
  -- The person's local day (YYYY-MM-DD) of the event the note is about
  event_at         TEXT,
  ours             INTEGER NOT NULL DEFAULT 0,
  -- Asked not to be brought up again: kept, never recalled
  quiet            INTEGER NOT NULL DEFAULT 0,
  faded            INTEGER NOT NULL DEFAULT 0,
  recalled_count   INTEGER NOT NULL DEFAULT 0,
  last_recalled_at INTEGER,
  -- JSON array of the chat message ids it was learned from
  message_ids      TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX memories_user_scope ON memories(user_id, scope, created_at);

-- Notes whose vector must be written or deleted (Vectorize is synced from here after each memory job and by cron).
CREATE TABLE vector_outbox (
  memory_id TEXT PRIMARY KEY,
  op        TEXT NOT NULL CHECK (op IN ('put', 'delete'))
);
CREATE TRIGGER memories_vector_insert AFTER INSERT ON memories BEGIN
  INSERT OR REPLACE INTO vector_outbox (memory_id, op) VALUES (NEW.id, 'put');
END;
CREATE TRIGGER memories_vector_update AFTER UPDATE OF text, scope ON memories BEGIN
  INSERT OR REPLACE INTO vector_outbox (memory_id, op) VALUES (NEW.id, 'put');
END;
CREATE TRIGGER memories_vector_delete AFTER DELETE ON memories BEGIN
  INSERT OR REPLACE INTO vector_outbox (memory_id, op) VALUES (OLD.id, 'delete');
END;

-- What the person asked a Character to forget: kept so it is not learned again from the lines around it.
CREATE TABLE forgotten (
  user_id    TEXT NOT NULL REFERENCES accounts(id),
  scope      TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX forgotten_user ON forgotten(user_id, created_at);

-- One row per person and Character they chat with: the relationship stage (harness/stage.ts) and safety state.
CREATE TABLE relationships (
  user_id              TEXT NOT NULL REFERENCES accounts(id),
  character_id         TEXT NOT NULL REFERENCES accounts(id),
  stage                TEXT NOT NULL DEFAULT 'stranger' CHECK (stage IN ('stranger', 'acquainted', 'flirting', 'partners')),
  stage_days           INTEGER NOT NULL DEFAULT 0,
  stage_day            TEXT,
  stage_messages       INTEGER NOT NULL DEFAULT 0,
  stage_warmth         INTEGER NOT NULL DEFAULT 0,
  flirt_days           INTEGER NOT NULL DEFAULT 0,
  flirt_day            TEXT,
  -- Relationship summary, rewritten by the memory job every few dozen messages; story has no writer yet
  summary              TEXT,
  summary_messages     INTEGER NOT NULL DEFAULT 0,
  story                TEXT,
  -- Set when they talked of harming themselves: the check-ins count from here (harness/safety/checkin.ts)
  check_in_from        INTEGER,
  check_ins            INTEGER NOT NULL DEFAULT 0,
  last_user_message_at INTEGER,
  updated_at           INTEGER NOT NULL,
  PRIMARY KEY (user_id, character_id)
) WITHOUT ROWID;

-- A country the person said they are in, for picking a crisis line (harness/safety/crisisCountry.ts).
CREATE TABLE ai_user_signals (
  user_id            TEXT PRIMARY KEY REFERENCES accounts(id),
  stated_country     TEXT,
  stated_country_at  INTEGER,
  updated_at         INTEGER NOT NULL
) WITHOUT ROWID;
