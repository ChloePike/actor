-- Drama search "which episode mentions x" (board DramaSearch): published episode titles in a trigram index for 3+
-- character terms, and their character pairs in episode_grams for 2-character terms (common in CJK). Triggers keep
-- both in step with the episodes table, like series_fts; gram_positions numbers the pairs since triggers cannot
-- use a recursive CTE. Titles past 120 characters only index their start.
CREATE VIRTUAL TABLE episodes_fts USING fts5 (title, content='', contentless_delete=1, tokenize='trigram');
CREATE TABLE gram_positions (n INTEGER PRIMARY KEY);
WITH RECURSIVE p(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM p WHERE n < 120) INSERT INTO gram_positions (n) SELECT n FROM p;
CREATE TABLE episode_grams (
  gram          TEXT NOT NULL,
  episode_rowid INTEGER NOT NULL,
  PRIMARY KEY (gram, episode_rowid)
) WITHOUT ROWID;
CREATE INDEX episode_grams_episode ON episode_grams (episode_rowid);

CREATE TRIGGER episodes_search_insert AFTER INSERT ON episodes WHEN new.status = 'published' BEGIN
  INSERT INTO episodes_fts (rowid, title) VALUES (new.rowid, new.title);
  INSERT OR IGNORE INTO episode_grams (gram, episode_rowid)
    SELECT substr(lower(new.title), n, 2), new.rowid FROM gram_positions WHERE n < length(new.title) AND instr(substr(new.title, n, 2), ' ') = 0;
END;
CREATE TRIGGER episodes_search_update AFTER UPDATE OF title, status ON episodes BEGIN
  DELETE FROM episodes_fts WHERE rowid = old.rowid;
  DELETE FROM episode_grams WHERE episode_rowid = old.rowid;
  INSERT INTO episodes_fts (rowid, title) SELECT new.rowid, new.title WHERE new.status = 'published';
  INSERT OR IGNORE INTO episode_grams (gram, episode_rowid)
    SELECT substr(lower(new.title), n, 2), new.rowid FROM gram_positions WHERE new.status = 'published' AND n < length(new.title) AND instr(substr(new.title, n, 2), ' ') = 0;
END;
CREATE TRIGGER episodes_search_delete AFTER DELETE ON episodes BEGIN
  DELETE FROM episodes_fts WHERE rowid = old.rowid;
  DELETE FROM episode_grams WHERE episode_rowid = old.rowid;
END;

INSERT INTO episodes_fts (rowid, title) SELECT rowid, title FROM episodes WHERE status = 'published';
INSERT OR IGNORE INTO episode_grams (gram, episode_rowid)
  SELECT substr(lower(e.title), p.n, 2), e.rowid FROM episodes e JOIN gram_positions p ON p.n < length(e.title)
   WHERE e.status = 'published' AND instr(substr(e.title, p.n, 2), ' ') = 0;
