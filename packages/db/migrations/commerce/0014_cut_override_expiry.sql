-- A per-account cut override may end on a date; after it the category default (or gold rate) applies again.
ALTER TABLE cut_overrides ADD COLUMN expires_at INTEGER;
