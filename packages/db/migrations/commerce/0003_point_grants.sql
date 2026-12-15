-- Monthly membership points are valid for their grant window only (functional spec: "valid for that month
-- only and do not roll over"). points_balance.balance stays the total spendable balance; the granted part of
-- it is tracked per grant so each grant can expire on its own date. Bought = balance - SUM(remaining).
CREATE TABLE point_grants (
  -- "<subscription id>:<grant index>", so a retried grant cannot be recorded twice
  id               TEXT PRIMARY KEY,
  account_id       TEXT NOT NULL,
  subscription_id  TEXT NOT NULL,
  points           INTEGER NOT NULL CHECK (points > 0),
  remaining        INTEGER NOT NULL CHECK (remaining >= 0),
  expires_at       INTEGER NOT NULL,
  created_at       INTEGER NOT NULL
) WITHOUT ROWID;
-- Spending order (earliest expiry first) and the balance screen
CREATE INDEX point_grants_account ON point_grants (account_id, expires_at) WHERE remaining > 0;
-- Expiry sweep in the 10-minute cron
CREATE INDEX point_grants_expiry ON point_grants (expires_at) WHERE remaining > 0;

-- New ledger reason 'grant_expired'. SQLite cannot alter a CHECK constraint, so the table is rebuilt.
CREATE TABLE points_ledger_new (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL,
  delta        INTEGER NOT NULL,
  bucket       TEXT NOT NULL DEFAULT 'balance' CHECK (bucket IN ('balance', 'earnings')),
  reason       TEXT NOT NULL CHECK (reason IN ('topup', 'subscription_grant', 'grant_expired', 'tip_sent', 'tip_received', 'message_sent', 'message_received', 'unlock_paid', 'unlock_earned', 'boost', 'character_slot', 'invite_reward', 'payout', 'refund', 'admin_adjust', 'platform_fee')),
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
