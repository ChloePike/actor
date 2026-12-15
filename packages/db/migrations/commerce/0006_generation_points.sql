-- New ledger reason 'generation': points the owner pays for images and videos their Characters generate
-- (functional spec, auto-post cost rules). SQLite cannot alter a CHECK constraint, so the table is rebuilt.
CREATE TABLE points_ledger_new (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL,
  delta        INTEGER NOT NULL,
  bucket       TEXT NOT NULL DEFAULT 'balance' CHECK (bucket IN ('balance', 'earnings')),
  reason       TEXT NOT NULL CHECK (reason IN ('topup', 'subscription_grant', 'grant_expired', 'tip_sent', 'tip_received', 'message_sent', 'message_received', 'unlock_paid', 'unlock_earned', 'boost', 'character_slot', 'generation', 'invite_reward', 'payout', 'refund', 'admin_adjust', 'platform_fee')),
  ref_type     TEXT,
  ref_id       TEXT,
  idem_key     TEXT UNIQUE,
  created_at   INTEGER NOT NULL
);
INSERT INTO points_ledger_new (id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at)
  SELECT id, account_id, delta, bucket, reason, ref_type, ref_id, idem_key, created_at FROM points_ledger;
DROP TABLE points_ledger;
ALTER TABLE points_ledger_new RENAME TO points_ledger;
CREATE INDEX points_ledger_account ON points_ledger (account_id, id DESC);
-- Points spent on one Character (studio analytics): ref_type 'character'
CREATE INDEX points_ledger_ref ON points_ledger (ref_type, ref_id, created_at) WHERE ref_type IS NOT NULL;
