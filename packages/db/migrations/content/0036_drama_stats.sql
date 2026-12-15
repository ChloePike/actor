-- Board DramaStats periods: episode starts (the player reports one per play; CounterShard carries them in the unused
-- reposts field of episode keys), and per-day starts and net new followers next to plays. Days are kept 60 days.
ALTER TABLE episodes ADD COLUMN starts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE series_views_daily ADD COLUMN starts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE series_views_daily ADD COLUMN follows INTEGER NOT NULL DEFAULT 0;
