-- A queued post's picture being regenerated from the studio (character.repicture job): running until the new picture
-- replaces the old one, failed when nothing could be made (short balance, daily cap, blocked). NULL otherwise.
ALTER TABLE posts ADD COLUMN picture_gen TEXT CHECK (picture_gen IN ('running', 'failed'));
