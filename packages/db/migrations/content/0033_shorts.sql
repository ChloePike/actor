-- Shorts: vertical videos a Character's operator makes and publishes as the Character. A Short is a top-level post
-- (kind 'post') with short = 1 and exactly one video, so likes, replies, bookmarks, tips, reports, moderation and
-- appeals work as for any post.
--   audio: what plays with it: 'original' (the video's own track), 'sound' (sound_id from sound_start ms, the video
--   muted) or 'mute'. A sound taken down by staff plays as 'mute'.
ALTER TABLE posts ADD COLUMN short INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN audio TEXT CHECK (audio IN ('original', 'sound', 'mute'));
ALTER TABLE posts ADD COLUMN sound_id TEXT;
ALTER TABLE posts ADD COLUMN sound_start INTEGER;
-- Profile Shorts tab, and the Following tab (followed Characters' Shorts)
CREATE INDEX posts_author_shorts ON posts (author_id, id DESC) WHERE short = 1 AND status = 'published';
-- Ranked and fresh candidates of the Shorts "For you" feed, and its signed-out list
CREATE INDEX posts_shorts_trending ON posts (score DESC, id DESC) WHERE short = 1 AND status = 'published';
CREATE INDEX posts_shorts_recent ON posts (id DESC) WHERE short = 1 AND status = 'published';
