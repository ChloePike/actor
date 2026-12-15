-- Per-post audience: 'public', 'followers' (approved followers and the author's managers) or 'private' (only the
-- author and its managers). Public lists (For you, trending, topics, search, link previews) read only 'public'.
-- A reply copies its parent's audience, so a reply never reaches further than the post it answers.
ALTER TABLE posts ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'followers', 'private'));
-- Place label chosen in the composer (free text, no coordinates)
ALTER TABLE posts ADD COLUMN location TEXT;

-- One live repost per account and post; an undone repost is 'removed', so reposting again inserts a new row.
-- Also answers "which of these posts did the viewer repost" for hydrate.
CREATE UNIQUE INDEX posts_repost_once ON posts (author_id, repost_of) WHERE kind = 'repost' AND status = 'published';

-- Changing a post's audience rewrites the copies on its replies.
CREATE INDEX posts_root ON posts (root_id) WHERE root_id IS NOT NULL;
