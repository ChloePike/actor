-- Author privacy copied onto posts, so public lists (For you, topics, search) drop private authors in SQL instead of
-- after the read (accounts live in the core database). Set at insert from the author and rewritten by the
-- posts.privacy job whenever an account toggles privacy.
-- Backfill: existing posts start at 0. After deploying, call POST /api/v1/admin/maintenance/post-privacy once; it
-- enqueues posts.privacy for every private account. Both jobs are idempotent, so running it again is harmless.
-- Until then the read-side visibility filter still hides those posts; lists are only shorter.
ALTER TABLE posts ADD COLUMN author_private INTEGER NOT NULL DEFAULT 0;
-- Every post of one author, for the privacy rewrite (posts_author only covers published top-level posts)
CREATE INDEX posts_author_privacy ON posts (author_id, author_private);

-- AI gate for Character-generated posts. NULL: not gated. 'pending': a draft waiting for the moderation.scan
-- verdict, published (or scheduled) on pass. 'flagged': blocked; stays a draft in the owner's queue with ai_labels
-- (JSON array). Gated posts keep status 'draft', so no read, counter, fan-out or search path sees them.
ALTER TABLE posts ADD COLUMN ai_status TEXT CHECK (ai_status IN ('pending', 'flagged'));
ALTER TABLE posts ADD COLUMN ai_labels TEXT;
