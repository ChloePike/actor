-- Featured slots on the home feed (posts at the top of the first For you page) and in new-account follow suggestions.
-- SQLite cannot widen a CHECK in place, so the table is rebuilt.
CREATE TABLE featured_slots_new (
  id          TEXT PRIMARY KEY,
  placement   TEXT NOT NULL CHECK (placement IN ('explore', 'drama', 'home', 'onboarding')),
  subject     TEXT NOT NULL CHECK (subject IN ('post', 'account', 'series')),
  subject_id  TEXT NOT NULL,
  weight      INTEGER NOT NULL DEFAULT 0,
  starts_at   INTEGER NOT NULL,
  ends_at     INTEGER,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
INSERT INTO featured_slots_new SELECT id, placement, subject, subject_id, weight, starts_at, ends_at, created_by, created_at FROM featured_slots;
DROP TABLE featured_slots;
ALTER TABLE featured_slots_new RENAME TO featured_slots;
CREATE INDEX featured_slots_placement ON featured_slots (placement, weight DESC, id);
