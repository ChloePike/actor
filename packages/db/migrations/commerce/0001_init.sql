-- commerce: subscriptions, points ledger, tips, paid unlocks, boosts, wallet, payouts, orders
-- Money is stored in minor units (integers); points are integers. The ledger is append-only; balances are derived.

CREATE TABLE plans (
  id            TEXT PRIMARY KEY,
  tier          INTEGER NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  price_minor   INTEGER NOT NULL,
  currency      TEXT NOT NULL,
  period_days   INTEGER NOT NULL DEFAULT 30,
  -- Entitlements (JSON): Character slots, daily stories, auto-posting, blue check, etc.
  entitlements  TEXT NOT NULL,
  monthly_points INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1
) WITHOUT ROWID;

CREATE TABLE subscriptions (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL,
  plan_id       TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('active', 'past_due', 'canceled', 'expired')),
  current_start INTEGER NOT NULL,
  current_end   INTEGER NOT NULL,
  cancel_at_end INTEGER NOT NULL DEFAULT 0,
  provider      TEXT NOT NULL,
  provider_ref  TEXT,
  created_at    INTEGER NOT NULL
);
CREATE INDEX subscriptions_account ON subscriptions (account_id, current_end DESC);
CREATE INDEX subscriptions_renewal ON subscriptions (status, current_end);

CREATE TABLE points_balance (
  account_id  TEXT PRIMARY KEY,
  balance     INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  -- Withdrawable earnings in points; only creator-program members can cash out
  earnings    INTEGER NOT NULL DEFAULT 0 CHECK (earnings >= 0),
  updated_at  INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE points_ledger (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL,
  delta        INTEGER NOT NULL,
  bucket       TEXT NOT NULL DEFAULT 'balance' CHECK (bucket IN ('balance', 'earnings')),
  reason       TEXT NOT NULL CHECK (reason IN ('topup', 'subscription_grant', 'tip_sent', 'tip_received', 'message_sent', 'message_received', 'unlock_paid', 'unlock_earned', 'boost', 'character_slot', 'invite_reward', 'payout', 'refund', 'admin_adjust', 'platform_fee')),
  ref_type     TEXT,
  ref_id       TEXT,
  -- Idempotency key: retried requests never double-post
  idem_key     TEXT UNIQUE,
  created_at   INTEGER NOT NULL
);
CREATE INDEX points_ledger_account ON points_ledger (account_id, id DESC);

CREATE TABLE orders (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('points', 'subscription', 'character_slot')),
  sku           TEXT NOT NULL,
  amount_minor  INTEGER NOT NULL,
  currency      TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
  provider      TEXT NOT NULL,
  provider_ref  TEXT,
  created_at    INTEGER NOT NULL,
  paid_at       INTEGER
);
CREATE INDEX orders_account ON orders (account_id, id DESC);

CREATE TABLE payment_events (
  provider    TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  order_id    TEXT,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (provider, event_id)
) WITHOUT ROWID;

CREATE TABLE tips (
  id          TEXT PRIMARY KEY,
  from_id     TEXT NOT NULL,
  to_id       TEXT NOT NULL,
  points      INTEGER NOT NULL CHECK (points > 0),
  subject     TEXT,
  subject_id  TEXT,
  note        TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX tips_to ON tips (to_id, id DESC);

-- Drama unlocks: per episode or whole series
CREATE TABLE unlocks (
  account_id  TEXT NOT NULL,
  series_id   TEXT NOT NULL,
  -- 0 means the whole series
  episode_idx INTEGER NOT NULL,
  points      INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (account_id, series_id, episode_idx)
) WITHOUT ROWID;

CREATE TABLE boosts (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL,
  post_id     TEXT NOT NULL,
  points      INTEGER NOT NULL,
  hours       INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX boosts_account ON boosts (account_id, id DESC);

CREATE TABLE payout_methods (
  account_id   TEXT PRIMARY KEY,
  method       TEXT NOT NULL,
  -- Account details stay with the payment provider; we keep only its reference and a masked label
  provider_ref TEXT NOT NULL,
  masked       TEXT NOT NULL,
  updated_at   INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE payouts (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL,
  points        INTEGER NOT NULL,
  amount_minor  INTEGER NOT NULL,
  currency      TEXT NOT NULL,
  fee_minor     INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL CHECK (status IN ('requested', 'approved', 'processing', 'paid', 'rejected', 'failed')),
  provider_ref  TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX payouts_account ON payouts (account_id, id DESC);
CREATE INDEX payouts_status ON payouts (status, id);
