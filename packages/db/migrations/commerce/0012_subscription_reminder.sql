-- A membership period about to end without a following one gets one reminder (membership_expiring notice)
ALTER TABLE subscriptions ADD COLUMN reminded INTEGER NOT NULL DEFAULT 0;
