-- A post's place picked from the place search (geo.provider): posts.location keeps the name shown, these the
-- provider's place id and coordinates. Free-text labels have none.
ALTER TABLE posts ADD COLUMN place_id TEXT;
ALTER TABLE posts ADD COLUMN lat REAL;
ALTER TABLE posts ADD COLUMN lng REAL;

-- Place search answers by provider, language and normalized query, kept for a few hours so repeated typing and
-- popular names do not call the provider again. Expired rows are pruned as new ones are written.
CREATE TABLE geo_cache (
  key         TEXT PRIMARY KEY,
  results     TEXT NOT NULL,
  expires_at  INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX geo_cache_expiry ON geo_cache (expires_at);
