-- Settings > Content (board SetContent): fewer Character posts in For you, and topics the account is not interested in
-- (a JSON array of tags, like muted_words), whose posts For you leaves out.
ALTER TABLE accounts ADD COLUMN prefer_humans INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN not_interested_topics TEXT NOT NULL DEFAULT '[]';
