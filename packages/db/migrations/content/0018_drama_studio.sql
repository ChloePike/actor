-- Studio series fields from the spec: genre and planned episode count. removed_from keeps the status a series had
-- before a takedown, so a restore puts a completed (or draft) series back as it was.
ALTER TABLE series ADD COLUMN genre TEXT CHECK (genre IN ('suspense', 'urban', 'slice_of_life', 'romance', 'fantasy'));
ALTER TABLE series ADD COLUMN planned_episodes INTEGER;
ALTER TABLE series ADD COLUMN removed_from TEXT CHECK (removed_from IN ('draft', 'ongoing', 'completed'));

-- Admin "reported" drama filter: open reports per subject, without scanning closed ones.
CREATE INDEX reports_open_subject ON reports (subject, subject_id) WHERE status = 'open';

-- Series-title grams for queries the trigram index cannot answer (no term of 3+ characters): single non-ASCII
-- letters and digits, and pairs of letters or digits, folded like the account search. Every series is indexed
-- whatever its status; the search filters on status. Written by drama.upsertSeries in the same batch as the title;
-- existing series are filled by POST /api/v1/admin/maintenance/series-search.
CREATE TABLE series_grams (
  gram         TEXT NOT NULL,
  series_rowid INTEGER NOT NULL,
  PRIMARY KEY (gram, series_rowid)
) WITHOUT ROWID;
CREATE INDEX series_grams_series ON series_grams (series_rowid);
