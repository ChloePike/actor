-- Announcements can also go out as a Web Push (through each account's notification preferences and quiet hours).
-- pushed_at is set when the delivery starts, so an edit never sends it twice.
ALTER TABLE announcements ADD COLUMN push INTEGER NOT NULL DEFAULT 0;
ALTER TABLE announcements ADD COLUMN pushed_at INTEGER;
