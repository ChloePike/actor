-- Profile and account settings: NSFW account mark, private likes, pinned post, username change interval,
-- the deletion undo period, and the content filters (muted words, hidden content kinds).

-- The owner marked the whole account NSFW: the profile shows the mark and new posts default to NSFW.
ALTER TABLE accounts ADD COLUMN nsfw_account INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN likes_private INTEGER NOT NULL DEFAULT 0;
-- A post (content DB) pinned to the top of the profile
ALTER TABLE accounts ADD COLUMN pinned_post_id TEXT;
-- Set on every username change after sign-up; the next change waits for `account.username_change_days`.
ALTER TABLE accounts ADD COLUMN username_changed_at INTEGER;
-- While status = 'deleting': when the deletion becomes final. Signing in before then restores the account.
ALTER TABLE accounts ADD COLUMN delete_after INTEGER;
-- JSON arrays: words (and #topics) muted in feeds, replies and notifications; hidden content kinds (ai, video).
ALTER TABLE accounts ADD COLUMN muted_words TEXT NOT NULL DEFAULT '[]';
ALTER TABLE accounts ADD COLUMN hidden_kinds TEXT NOT NULL DEFAULT '[]';
-- How NSFW content shows to an adult: hide (not in feeds or search), blur (tap to show), show. Replaces show_nsfw,
-- whose opt-in becomes 'show'. Under-age accounts always get 'hide', whatever is stored.
ALTER TABLE accounts ADD COLUMN nsfw_display TEXT NOT NULL DEFAULT 'blur' CHECK (nsfw_display IN ('hide', 'blur', 'show'));
UPDATE accounts SET nsfw_display = 'show' WHERE show_nsfw = 1;

CREATE INDEX accounts_delete_due ON accounts (delete_after) WHERE status = 'deleting';
-- Suggested follows and the people ranking: public human accounts by followers
CREATE INDEX accounts_human_rank ON accounts (followers DESC, id DESC) WHERE kind = 'human' AND status = 'active' AND is_private = 0;

-- Topics picked during onboarding (and later in settings); they seed the interest vector.
CREATE TABLE account_interests (
  account_id  TEXT NOT NULL,
  tag         TEXT NOT NULL COLLATE NOCASE,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (account_id, tag)
) WITHOUT ROWID;
