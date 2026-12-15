-- Payments: plans become a price list (monthly and yearly per tier); entitlements live in config ("tiers").
-- Subscriptions are prepaid periods, one row per paid order (id = order id), so fulfillment is idempotent
-- and renewals stack. Local providers rarely support card-on-file renewal, so there is no auto-charge.

DROP TABLE plans;
CREATE TABLE plans (
  id           TEXT PRIMARY KEY,
  tier         INTEGER NOT NULL CHECK (tier > 0),
  period       TEXT NOT NULL CHECK (period IN ('month', 'year')),
  period_days  INTEGER NOT NULL,
  price_minor  INTEGER NOT NULL CHECK (price_minor > 0),
  currency     TEXT NOT NULL,
  active       INTEGER NOT NULL DEFAULT 1
) WITHOUT ROWID;

-- Suggested prices from the functional spec; editable in the admin console
INSERT INTO plans (id, tier, period, period_days, price_minor, currency) VALUES
  ('basic_month', 1, 'month', 30, 299, 'USD'),
  ('basic_year', 1, 'year', 365, 2999, 'USD'),
  ('blue_month', 2, 'month', 30, 799, 'USD'),
  ('blue_year', 2, 'year', 365, 7999, 'USD');

CREATE INDEX subscriptions_active ON subscriptions (account_id, status, current_start, current_end);

-- Payout details are collected on the provider's page; ready once the provider can pay out to it
ALTER TABLE payout_methods ADD COLUMN ready INTEGER NOT NULL DEFAULT 0;

-- Payout destination is frozen at request time; note holds the rejection or failure reason
ALTER TABLE payouts ADD COLUMN destination_ref TEXT;
ALTER TABLE payouts ADD COLUMN note TEXT;

-- What the order buys, frozen at checkout: points for a pack, days for a plan
ALTER TABLE orders ADD COLUMN quantity INTEGER NOT NULL DEFAULT 0;

-- Monthly points grants already issued for this subscription period (one per 30 days)
ALTER TABLE subscriptions ADD COLUMN grants INTEGER NOT NULL DEFAULT 0;
