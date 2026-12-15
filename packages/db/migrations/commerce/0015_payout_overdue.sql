-- Payout requests left unreviewed past payout.review_days are reported to staff once (the 10-minute cron).
ALTER TABLE payouts ADD COLUMN overdue_at INTEGER;
