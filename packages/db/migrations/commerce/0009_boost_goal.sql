-- What the buyer wants from a boost (more views, followers or chats); the results lead with the matching metric.
-- author_id is the boosted post's author, so new chats with it can be credited to its running boost (CounterShard
-- key "m:<accountId>", bumped by the first message someone sends in a new one-to-one chat). start_views is the
-- post's views at the start.
ALTER TABLE boosts ADD COLUMN goal TEXT NOT NULL DEFAULT 'views' CHECK (goal IN ('views', 'followers', 'chats'));
ALTER TABLE boosts ADD COLUMN author_id TEXT;
ALTER TABLE boosts ADD COLUMN start_views INTEGER NOT NULL DEFAULT 0;
ALTER TABLE boosts ADD COLUMN chats INTEGER NOT NULL DEFAULT 0;
CREATE INDEX boosts_author ON boosts (author_id) WHERE status = 'active';
