-- AI blocks of live content go to human review instead of being final. A blocked upload's objects are moved to a
-- private quarantine (quarantine/<key> in the private bucket) instead of being deleted, so an overturn can bring them
-- back.

-- pending: waiting for staff; confirmed: staff kept the block; overturned: staff (or an appeal) reversed it.
-- NULL: logged only (content that never went live, labels that are never kept for review, blocks before this migration).
ALTER TABLE moderation_blocks ADD COLUMN status TEXT CHECK (status IN ('pending', 'confirmed', 'overturned'));
-- The takedown record (core account_penalties.id) the block wrote, if any
ALTER TABLE moderation_blocks ADD COLUMN penalty_id TEXT;
-- JSON of what the block changed (posts and their earlier status, Stories, avatars, the chat message, the library
-- asset, objects moved), so an overturn puts back exactly that
ALTER TABLE moderation_blocks ADD COLUMN held TEXT;
-- Where the quarantined objects should be: held (quarantine), restored (back in the public bucket), deleted.
-- The media.hold job moves them to match. NULL: no objects kept.
ALTER TABLE moderation_blocks ADD COLUMN objects TEXT CHECK (objects IN ('held', 'restored', 'deleted'));
ALTER TABLE moderation_blocks ADD COLUMN reviewed_by TEXT;
ALTER TABLE moderation_blocks ADD COLUMN reviewed_at INTEGER;

-- Console list per status, newest first
CREATE INDEX moderation_blocks_status ON moderation_blocks (status, id);
-- Appeal reversal finds the block of a takedown record
CREATE INDEX moderation_blocks_penalty ON moderation_blocks (penalty_id) WHERE penalty_id IS NOT NULL;
-- Quarantine expiry (cron): held objects, oldest first
CREATE INDEX moderation_blocks_held ON moderation_blocks (created_at) WHERE objects = 'held';
