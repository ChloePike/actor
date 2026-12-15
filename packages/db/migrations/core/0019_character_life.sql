-- Characters on their own: scheduler, status, appearance, templates, auto-interaction, initiated
-- messages, and extra Character slots.

-- Scheduler: the Character's IANA time zone and its active hours there, [active_from, active_to) in local hours,
-- wrapping past midnight when active_from > active_to. Auto-posts, initiated messages and auto-interaction run inside.
ALTER TABLE characters ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE characters ADD COLUMN active_from INTEGER NOT NULL DEFAULT 9;
ALTER TABLE characters ADD COLUMN active_to INTEGER NOT NULL DEFAULT 23;
-- Initiated messages (owner switch): texts to people who chatted with it, within their own frequency setting.
ALTER TABLE characters ADD COLUMN initiate INTEGER NOT NULL DEFAULT 0;
-- Status: paused by the owner; paused because the owner has more Characters than slots (characters.syncSlots).
-- Either stops auto-production, replies and chat. "Only me" is accounts.only_me.
ALTER TABLE characters ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
ALTER TABLE characters ADD COLUMN slot_paused INTEGER NOT NULL DEFAULT 0;
-- Appearance: reference images (JSON array of media keys) and the locked art style used in every generated image.
ALTER TABLE characters ADD COLUMN ref_images TEXT NOT NULL DEFAULT '[]';
ALTER TABLE characters ADD COLUMN style_lock TEXT NOT NULL DEFAULT '';
-- Offered in the creation wizard as a template (its persona details, never its account or memory).
ALTER TABLE characters ADD COLUMN template INTEGER NOT NULL DEFAULT 0;
CREATE INDEX characters_template ON characters (account_id) WHERE template = 1;
CREATE INDEX characters_active ON characters (account_id) WHERE review_status = 'approved' AND paused = 0 AND slot_paused = 0;

-- "Only me": nobody but the owner and the agency's members sees the Character (graph.visibility); its posts are
-- kept out of public lists like a private account's (posts.author_private).
ALTER TABLE accounts ADD COLUMN only_me INTEGER NOT NULL DEFAULT 0;
-- How often Characters may text this person first (accounts.text_first is the off switch).
ALTER TABLE accounts ADD COLUMN text_first_rate TEXT NOT NULL DEFAULT 'normal' CHECK (text_first_rate IN ('low', 'normal', 'often'));
-- The last message the Character sent on its own in this pair (initiated messages and night first texts).
ALTER TABLE relationships ADD COLUMN initiated_at INTEGER;
CREATE INDEX relationships_character ON relationships (character_id, last_user_message_at);

-- Daily counters of what a Character did by itself, per local day: the caps of auto-interaction (character.interaction).
CREATE TABLE character_actions (
  character_id TEXT NOT NULL,
  day          TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('comment', 'reply', 'like', 'follow', 'quote', 'dm', 'image', 'video')),
  n            INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (character_id, day, kind)
) WITHOUT ROWID;

-- Feuds between Characters: what was said, newest last, so the next meeting picks up the thread.
CREATE TABLE character_feuds (
  character_id TEXT NOT NULL,
  opponent_id  TEXT NOT NULL,
  -- JSON array of {by, text, at}, the last few exchanges
  lines        TEXT NOT NULL DEFAULT '[]',
  rounds       INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (character_id, opponent_id)
) WITHOUT ROWID;

-- Extra Character slots, bought one at a time and renewed every 30 days: with points (renew = 1, charged by the
-- 10-minute cron) or a direct payment (an order of kind 'character_slot'; each paid order adds a period).
CREATE TABLE character_slots (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES accounts(id),
  method      TEXT NOT NULL CHECK (method IN ('points', 'order')),
  paid_until  INTEGER NOT NULL,
  renew       INTEGER NOT NULL DEFAULT 1,
  periods     INTEGER NOT NULL DEFAULT 1,
  -- The order that paid the latest period, so a redelivered payment event cannot add it twice
  last_order  TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX character_slots_owner ON character_slots (owner_id, paid_until);
CREATE INDEX character_slots_due ON character_slots (paid_until) WHERE renew = 1 AND method = 'points';
CREATE INDEX character_slots_expiry ON character_slots (paid_until) WHERE renew = 0;
