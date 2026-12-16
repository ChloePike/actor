-- Outbound links in user content go through /l/<code>, served by the web edge Worker (domain/links).
-- code: random base62; url: the normalized target; url_hash: hex SHA-256 prefix of url, so one URL has one code.
-- clicks are flushed from CounterShard (key l:<code>), never written per click. blocked_at: staff stopped the link.
CREATE TABLE short_links (
  code        TEXT PRIMARY KEY,
  url         TEXT NOT NULL,
  url_hash    TEXT NOT NULL UNIQUE,
  host        TEXT NOT NULL,
  creator_id  TEXT,
  clicks      INTEGER NOT NULL DEFAULT 0,
  blocked_at  INTEGER,
  created_at  INTEGER NOT NULL
) WITHOUT ROWID;
-- Console: search by domain (prefix), top clicked, recent, blocked
CREATE INDEX short_links_host ON short_links (host, code);
CREATE INDEX short_links_clicks ON short_links (clicks DESC, code DESC);
CREATE INDEX short_links_recent ON short_links (created_at DESC, code DESC);
CREATE INDEX short_links_blocked ON short_links (blocked_at DESC, code DESC) WHERE blocked_at IS NOT NULL;
