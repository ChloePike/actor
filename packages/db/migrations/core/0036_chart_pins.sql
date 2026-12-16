-- Entries staff pinned to the top of an explore chart, in position order; the chart reads leave them out of the
-- ranked range so no page repeats them.
CREATE TABLE chart_pins (
  chart       TEXT NOT NULL CHECK (chart IN ('characters', 'rising', 'drama')),
  subject_id  TEXT NOT NULL,
  position    INTEGER NOT NULL,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (chart, subject_id)
) WITHOUT ROWID;
