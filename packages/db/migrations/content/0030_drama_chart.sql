-- Weekly drama chart and genre shelf. CounterShard adds episode plays to series.views and to the series' row of the
-- day (UTC epoch day) in series_views_daily; the 10-minute cron sums the last 7 days into series.week_views and
-- deletes older days.
CREATE TABLE series_views_daily (
  series_id TEXT NOT NULL,
  day       INTEGER NOT NULL,
  views     INTEGER NOT NULL,
  PRIMARY KEY (series_id, day)
) WITHOUT ROWID;
CREATE INDEX series_views_daily_day ON series_views_daily (day);

ALTER TABLE series ADD COLUMN week_views INTEGER NOT NULL DEFAULT 0;
CREATE INDEX series_week ON series (week_views DESC, id DESC) WHERE status IN ('ongoing', 'completed') AND week_views > 0;
CREATE INDEX series_genre_rank ON series (genre, score DESC, id DESC) WHERE status IN ('ongoing', 'completed');

-- series.views was never written before; start it from the episodes' counts.
UPDATE series SET views = (SELECT COALESCE(SUM(views), 0) FROM episodes WHERE series_id = series.id);
