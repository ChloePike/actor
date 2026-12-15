-- Takedown refunds. A refunded unlock no longer grants access and keeps its row so a later purchase of the same
-- episode gets a fresh idempotency key; the refund's own key carries the purchase's created_at, so each purchase
-- is refunded at most once.
ALTER TABLE unlocks ADD COLUMN refunded_at INTEGER;
-- The creator's net share of the purchase, clawed back from earnings on refund
ALTER TABLE unlocks ADD COLUMN earned INTEGER NOT NULL DEFAULT 0;
UPDATE unlocks SET earned = COALESCE(
  (SELECT delta FROM points_ledger WHERE idem_key = 'unlock:' || unlocks.account_id || ':' || unlocks.series_id || ':' || unlocks.episode_idx || ':earn'),
  0
);
-- Refund job: open unlocks of a series or one of its episodes
CREATE INDEX unlocks_series ON unlocks (series_id, episode_idx) WHERE refunded_at IS NULL;
