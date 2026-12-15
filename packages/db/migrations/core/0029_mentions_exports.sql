-- Who can @mention the account (spec: Privacy > who can @mention me): everyone, only accounts it follows, or nobody.
-- Applied to the mention pickers, mention notifications of posts and Stories, and @mentions in group chats.
ALTER TABLE accounts ADD COLUMN mention_policy TEXT NOT NULL DEFAULT 'everyone' CHECK (mention_policy IN ('everyone', 'following', 'nobody'));

-- Data export requests. id is the request time in ms (the archive key and its 7-day expiry derive from it).
-- parts: JSON array of what the archive holds (content, messages, characters, money). A pending or running export
-- can be cancelled; the job then stores nothing.
CREATE TABLE data_exports (
  account_id  TEXT NOT NULL,
  id          TEXT NOT NULL,
  parts       TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'cancelled')),
  created_at  INTEGER NOT NULL,
  done_at     INTEGER,
  PRIMARY KEY (account_id, id)
) WITHOUT ROWID;
