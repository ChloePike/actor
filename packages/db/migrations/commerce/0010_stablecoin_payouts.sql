-- Stablecoin payouts, an earnings holding period and clawbacks.
-- SQLite cannot alter a CHECK constraint, so points_balance, points_ledger, orders and payouts are rebuilt.

-- earnings may go negative: a clawback takes back more than is left, and payouts stay blocked until it is covered.
-- earnings is the whole earnings balance; the part still held is SUM(earning_holds.remaining) with available_at in
-- the future, the rest is withdrawable. Existing balances carry no holds, so they are all withdrawable.
CREATE TABLE points_balance_new (
  account_id  TEXT PRIMARY KEY,
  balance     INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  earnings    INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
) WITHOUT ROWID;
INSERT INTO points_balance_new (account_id, balance, earnings, updated_at) SELECT account_id, balance, earnings, updated_at FROM points_balance;
DROP TABLE points_balance;
ALTER TABLE points_balance_new RENAME TO points_balance;

-- New ledger reason 'clawback': earnings taken back after a refund, a card dispute or a drama takedown
CREATE TABLE points_ledger_new (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL,
  delta        INTEGER NOT NULL,
  bucket       TEXT NOT NULL DEFAULT 'balance' CHECK (bucket IN ('balance', 'earnings')),
  reason       TEXT NOT NULL CHECK (reason IN ('topup', 'subscription_grant', 'grant_expired', 'tip_sent', 'tip_received', 'message_sent', 'message_received', 'unlock_paid', 'unlock_earned', 'boost', 'character_slot', 'generation', 'invite_reward', 'payout', 'refund', 'clawback', 'admin_adjust', 'platform_fee')),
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

-- One row per earnings credit (id = its ledger row): held until available_at (payout.hold_days after the credit).
-- remaining shrinks when a clawback takes from pending earnings. Rows past available_at are simply ignored.
CREATE TABLE earning_holds (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL,
  points        INTEGER NOT NULL CHECK (points > 0),
  remaining     INTEGER NOT NULL CHECK (remaining >= 0),
  available_at  INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX earning_holds_account ON earning_holds (account_id, available_at) WHERE remaining > 0;

-- Earnings taken back from a payee. debit_id is the payer's debit the points came from and gross the part of it
-- recovered, so one debit is never recovered twice (by two refunded orders, or by a takedown and a refund).
-- from_pending is how much came out of held earnings; the rest came out of withdrawable earnings.
CREATE TABLE clawbacks (
  id            TEXT PRIMARY KEY,
  payee_id      TEXT NOT NULL,
  points        INTEGER NOT NULL CHECK (points >= 0),
  from_pending  INTEGER NOT NULL DEFAULT 0,
  source        TEXT NOT NULL CHECK (source IN ('refund', 'dispute', 'takedown')),
  order_id      TEXT,
  debit_id      TEXT,
  gross         INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX clawbacks_debit ON clawbacks (debit_id) WHERE debit_id IS NOT NULL;
CREATE INDEX clawbacks_payee ON clawbacks (payee_id, created_at);

-- Order status 'disputed': a card dispute was opened; what the order bought was clawed back
CREATE TABLE orders_new (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('points', 'subscription', 'character_slot')),
  sku           TEXT NOT NULL,
  amount_minor  INTEGER NOT NULL,
  currency      TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'failed', 'refunded', 'disputed')),
  provider      TEXT NOT NULL,
  provider_ref  TEXT,
  created_at    INTEGER NOT NULL,
  paid_at       INTEGER,
  quantity      INTEGER NOT NULL DEFAULT 0
);
INSERT INTO orders_new (id, account_id, kind, sku, amount_minor, currency, status, provider, provider_ref, created_at, paid_at, quantity)
  SELECT id, account_id, kind, sku, amount_minor, currency, status, provider, provider_ref, created_at, paid_at, quantity FROM orders;
DROP TABLE orders;
ALTER TABLE orders_new RENAME TO orders;
CREATE INDEX orders_account ON orders (account_id, id DESC);
CREATE INDEX orders_paid ON orders (paid_at) WHERE paid_at IS NOT NULL;

-- Payout method: a stablecoin address on one network. A changed address is usable from usable_at.
-- The Stripe Connect references are dropped: payouts no longer go through Stripe.
DROP TABLE payout_methods;
CREATE TABLE payout_methods (
  account_id  TEXT PRIMARY KEY,
  network     TEXT NOT NULL,
  token       TEXT NOT NULL CHECK (token IN ('USDC', 'USDT')),
  address     TEXT NOT NULL,
  usable_at   INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) WITHOUT ROWID;

-- account_id is whose earnings are withdrawn (the requester or one of their Characters), requested_by the person
-- paid. The destination is frozen at request time; tx_hash is recorded when the payout is sent. 'paid' became 'sent'.
CREATE TABLE payouts_new (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL,
  requested_by  TEXT NOT NULL,
  points        INTEGER NOT NULL,
  amount_minor  INTEGER NOT NULL,
  currency      TEXT NOT NULL,
  fee_minor     INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL CHECK (status IN ('requested', 'approved', 'processing', 'sent', 'rejected', 'failed')),
  network       TEXT,
  token         TEXT,
  address       TEXT,
  tx_hash       TEXT,
  note          TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
INSERT INTO payouts_new (id, account_id, requested_by, points, amount_minor, currency, fee_minor, status, tx_hash, note, created_at, updated_at)
  SELECT id, account_id, account_id, points, amount_minor, currency, fee_minor, CASE status WHEN 'paid' THEN 'sent' ELSE status END, NULL, note, created_at, updated_at FROM payouts;
DROP TABLE payouts;
ALTER TABLE payouts_new RENAME TO payouts;
CREATE INDEX payouts_account ON payouts (account_id, id DESC);
CREATE INDEX payouts_requester ON payouts (requested_by, id DESC);
CREATE INDEX payouts_status ON payouts (status, id);
