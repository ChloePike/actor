-- Appeals (internal complaint handling): the affected account contests a takedown or a penalty once, staff uphold or
-- reverse it. Takedown records now name what was taken down, so a reversal can restore it.

-- Takedowns: the item's kind (post, story, comment, episode, series, sound, group, media, answer, character) and id.
-- NULL on penalties and on takedowns recorded before this migration.
ALTER TABLE account_penalties ADD COLUMN subject TEXT;
ALTER TABLE account_penalties ADD COLUMN subject_id TEXT;
-- Set when an appeal reversed the decision: it no longer counts toward creator eligibility or the automatic rate limit.
ALTER TABLE account_penalties ADD COLUMN reversed_at INTEGER;

-- One appeal per decision (account_penalties row). account_id is the account the decision is about; for a
-- Character that is the Character, filed by its owner.
CREATE TABLE appeals (
  id          TEXT PRIMARY KEY,
  penalty_id  TEXT NOT NULL UNIQUE,
  account_id  TEXT NOT NULL,
  text        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('open', 'upheld', 'reversed')),
  decided_by  TEXT,
  note        TEXT,
  decided_at  INTEGER,
  created_at  INTEGER NOT NULL
) WITHOUT ROWID;
-- Staff list per status, newest first; per account for the console's account filter
CREATE INDEX appeals_status ON appeals (status, id);
CREATE INDEX appeals_account ON appeals (account_id, id);
