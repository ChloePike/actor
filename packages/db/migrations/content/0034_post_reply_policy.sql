-- Board Compose: "who can reply" (everyone, people the author follows, people the post mentions). Replies copy their
-- root's policy so lists can show it without reading the root. A post's music uses posts.sound_id (content/0033)
-- with short = 0.
ALTER TABLE posts ADD COLUMN reply_policy TEXT NOT NULL DEFAULT 'everyone';
