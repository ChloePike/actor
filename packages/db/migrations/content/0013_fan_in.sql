-- Fan-in on read: newest posts of one author by publish time, for the "Following" feed of large accounts.
CREATE INDEX posts_author_time ON posts (author_id, created_at DESC, id DESC) WHERE status = 'published' AND kind <> 'reply';
