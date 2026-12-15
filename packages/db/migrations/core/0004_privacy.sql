-- Private accounts: following one creates a pending request that the owner (or anyone managing the account) approves.
CREATE TABLE follow_requests (
  requester_id  TEXT NOT NULL,
  target_id     TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (requester_id, target_id)
) WITHOUT ROWID;
-- Owner's request list, newest first; cursor = (created_at, requester_id)
CREATE INDEX follow_requests_target ON follow_requests (target_id, created_at DESC, requester_id);

-- Settings "Blocked accounts" list, newest first; cursor = (created_at, target_id)
CREATE INDEX blocks_account_time ON blocks (account_id, kind, created_at DESC, target_id);
