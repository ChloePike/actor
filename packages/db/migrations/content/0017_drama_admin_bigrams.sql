-- Studio "My dramas" list (series by owner) and the admin drama list (by status, newest first)
CREATE INDEX series_owner ON series (owner_id, id DESC);
CREATE INDEX series_status ON series (status, id DESC);

-- Display-name bigrams for 2-character searches the prefix index cannot answer (a given name inside a full CJK
-- name). Only grams of two non-ASCII letters or digits are stored. Kept by the search.index job next to accounts_fts
-- and keyed by the accounts rowid like it.
CREATE TABLE accounts_bigrams (
  gram          TEXT NOT NULL,
  account_rowid INTEGER NOT NULL,
  PRIMARY KEY (gram, account_rowid)
) WITHOUT ROWID;
CREATE INDEX accounts_bigrams_account ON accounts_bigrams (account_rowid);
