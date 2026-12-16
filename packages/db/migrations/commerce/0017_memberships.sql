-- Auto-renewing memberships: one row per provider subscription, id = the checkout order that started it.
-- Each paid invoice is an order (kind 'subscription', provider_ref = the invoice) that adds a period to subscriptions,
-- so tiers, grants, refunds and disputes keep working per period. Prepaid periods bought before stay as they are.
CREATE TABLE memberships (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL,
  -- Plan billed now; next_plan_id is a downgrade that starts at the next renewal
  plan_id       TEXT NOT NULL,
  next_plan_id  TEXT,
  status        TEXT NOT NULL CHECK (status IN ('incomplete', 'active', 'past_due', 'canceled')),
  cancel_at_end INTEGER NOT NULL DEFAULT 0,
  -- End of the period billed last (the provider's renewal date)
  current_end   INTEGER NOT NULL DEFAULT 0,
  provider      TEXT NOT NULL,
  provider_ref  TEXT,
  customer_ref  TEXT,
  card_last4    TEXT,
  -- Time of the newest provider event applied; older ones do not overwrite the status
  synced_at     INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX memberships_account ON memberships (account_id, status);
CREATE UNIQUE INDEX memberships_ref ON memberships (provider, provider_ref);

ALTER TABLE subscriptions ADD COLUMN membership_id TEXT;
ALTER TABLE orders ADD COLUMN membership_id TEXT;
-- Renewal orders are found by their invoice (idempotent insert, refunds and disputes of subscription charges)
CREATE INDEX orders_provider_ref ON orders (provider_ref);
