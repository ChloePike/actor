-- Likes of an episode comment are deleted with the comment; the primary key leads with the account, so this finds
-- them by comment. Likes left behind by comments deleted before that are dropped here once.
CREATE INDEX episode_comment_likes_comment ON episode_comment_likes (comment_id);
DELETE FROM episode_comment_likes WHERE comment_id NOT IN (SELECT id FROM episode_comments);
