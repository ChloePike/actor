-- Board Compose: "who can reply" (everyone, people the author follows, people the post mentions) and one sound per
-- post. Replies copy their root's policy so lists can show it without reading the root.
ALTER TABLE posts ADD COLUMN reply_policy TEXT NOT NULL DEFAULT 'everyone';
ALTER TABLE posts ADD COLUMN sound_id TEXT;
