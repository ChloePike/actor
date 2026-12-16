-- Creator heat pool: each month a share of the platform's fee revenue (creator.heat_pool.share) is paid to eligible
-- creators and their Characters by heat score. New ledger reason 'heat_pool'; SQLite cannot alter a CHECK
-- constraint, so the ledger is rebuilt.
CREATE TABLE points_ledger_new (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL,
  delta        INTEGER NOT NULL,
  bucket       TEXT NOT NULL DEFAULT 'balance' CHECK (bucket IN ('balance', 'earnings')),
  reason       TEXT NOT NULL CHECK (reason IN ('topup', 'subscription_grant', 'grant_expired', 'tip_sent', 'tip_received', 'message_sent', 'message_received', 'unlock_paid', 'unlock_earned', 'boost', 'character_slot', 'generation', 'invite_reward', 'payout', 'refund', 'clawback', 'admin_adjust', 'platform_fee', 'heat_pool')),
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
CREATE INDEX points_ledger_ref ON points_ledger (ref_type, ref_id, created_at) WHERE ref_type IS NOT NULL;
CREATE INDEX points_ledger_message ON points_ledger (id DESC) WHERE reason = 'message_received';

-- One run per UTC month (YYYY-MM). revenue is the pool's input in points (today the platform's fees on tips, paid
-- messages, unlocks and library photos; ad revenue would be added to it), pool what is shared out, total_score the
-- sum of the recipients' weighted scores. Allocations are written once (computed_at) and then paid, so a rerun of a
-- failed month pays the same amounts.
CREATE TABLE heat_pool_runs (
  month        TEXT PRIMARY KEY,
  status       TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  revenue      INTEGER NOT NULL DEFAULT 0,
  share        REAL NOT NULL DEFAULT 0,
  gold_share   REAL NOT NULL DEFAULT 0,
  pool         INTEGER NOT NULL DEFAULT 0,
  total_score  REAL NOT NULL DEFAULT 0,
  recipients   INTEGER NOT NULL DEFAULT 0,
  paid         INTEGER NOT NULL DEFAULT 0,
  computed_at  INTEGER,
  error        TEXT,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER
) WITHOUT ROWID;

-- counts: distinct people per kind (JSON); score: the weighted sum; weight: the gold multiplier
CREATE TABLE heat_pool_allocations (
  month       TEXT NOT NULL,
  account_id  TEXT NOT NULL,
  counts      TEXT NOT NULL,
  score       REAL NOT NULL,
  weight      REAL NOT NULL DEFAULT 1,
  points      INTEGER NOT NULL,
  paid_at     INTEGER,
  PRIMARY KEY (month, account_id)
) WITHOUT ROWID;
CREATE INDEX heat_pool_allocations_rank ON heat_pool_allocations (month, points DESC, account_id);
CREATE INDEX heat_pool_allocations_unpaid ON heat_pool_allocations (month, account_id) WHERE paid_at IS NULL AND points > 0;
