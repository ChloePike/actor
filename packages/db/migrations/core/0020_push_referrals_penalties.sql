-- Web Push subscriptions, quiet hours, referrals, account penalties and the creator agreement.

-- One row per browser that allowed push. The endpoint is the push service URL and identifies the subscription.
CREATE TABLE push_subscriptions (
  endpoint    TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX push_subscriptions_account ON push_subscriptions (account_id);

-- Quiet hours in minutes after local midnight (accounts.time_zone); start = end or NULL means off. A window may wrap
-- past midnight. push_held_until: a summary push is queued for the end of the current window (one per window).
ALTER TABLE accounts ADD COLUMN quiet_start INTEGER;
ALTER TABLE accounts ADD COLUMN quiet_end INTEGER;
ALTER TABLE accounts ADD COLUMN push_held_until INTEGER;

-- Rate-limit penalty: the account's action limits are tightened (antispam.restricted_factor) until this time.
ALTER TABLE accounts ADD COLUMN restricted_until INTEGER;

-- Warnings, rate limits, suspensions and their lifting, plus a 'takedown' row for every staff takedown or AI block of
-- the account's content. Creator program eligibility reads the last 90 days of takedowns and rate limits.
CREATE TABLE account_penalties (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('warn', 'restrict', 'suspend', 'lift', 'takedown')),
  -- A REPORT_REASONS code, 'spam', or the takedown's subject kind
  reason      TEXT NOT NULL,
  note        TEXT,
  until       INTEGER,
  -- NULL for automatic penalties (spam blocks)
  actor_id    TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX account_penalties_account ON account_penalties (account_id, created_at DESC);

-- Referrals replace the unused single-use invites table: one reusable code per account, one row per invitee.
DROP TABLE invites;
CREATE TABLE invite_codes (
  account_id  TEXT PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at  INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE referrals (
  invitee_id      TEXT PRIMARY KEY,
  inviter_id      TEXT NOT NULL,
  -- 'capped': the signup counted against no reward (inviter over the monthly cap, or too many sign-ups from one network)
  status          TEXT NOT NULL CHECK (status IN ('joined', 'subscribed', 'capped')),
  -- Points the inviter got for this invitee so far
  inviter_points  INTEGER NOT NULL DEFAULT 0,
  -- Salted hash of the sign-up IP (abuse guard), never the address itself
  ip_hash         TEXT,
  created_at      INTEGER NOT NULL,
  subscribed_at   INTEGER
) WITHOUT ROWID;
CREATE INDEX referrals_inviter ON referrals (inviter_id, created_at, invitee_id);
CREATE INDEX referrals_ip ON referrals (ip_hash, created_at) WHERE ip_hash IS NOT NULL;

-- Creator program: the agreement version accepted with the application; rejected applicants wait before reapplying.
ALTER TABLE creator_program ADD COLUMN agreement TEXT;
